import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { packageAccess } from '../scripts/package-access.mjs';
import { render, suite } from './fixtures/consume.mjs';
import {
  application, at, capability, credential, credentialResult, definitionText, e1, e2Candidate, e2Documents, handoff,
  kioskId, outsidePriority, qualification, ref, scan, scanResult, scope, shared, subjects, target, values, wait, windowId,
} from './fixtures/architecture-baseline.mjs';
import { resultAt, resultStatement, structuredRules } from './fixtures/semantics.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-p0-'));
after(() => rmSync(base, { recursive: true, force: true }));
const [w, access, k, s, cwd, offline, hooks] =
  ['工作 根', '只读 根', '正式 知识', '授权 来源', '调用 目录', '离线 数据', 'hooks'].map(name => join(base, name));
for (const dir of [w, access, k, s, cwd, offline, hooks]) mkdirSync(dir);
const kb = join(k, 'kb');
mkdirSync(kb);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const media = join(process.env.SystemRoot, 'System32');
const workspaceZip = packageWorkspace(join(base, 'build-w'));
const accessZip = packageAccess(join(base, 'build-a'));
for (const [zip, dir] of [[workspaceZip, w], [accessZip, access]]) {
  execFileSync(join(media, 'tar.exe'), ['-xf', zip, '-C', dir]);
}

const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
Object.assign(gitEnv, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
const git = (...args) => execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
  '-c', 'user.name=P0 Fixture', '-c', 'user.email=p0@example.invalid', ...args], { cwd: k, env: gitEnv });
git('init', '-q', '-b', 'main', '--template=' + hooks);

function launch(folder, name, args, input, readOnly = false) {
  const launchArgs = [join(folder, name), ...args].map(arg => '"' + arg + '"').join(' ');
  const env = { ...process.env, KB_NODE_EXE: process.execPath };
  if (readOnly) {
    for (const key of Object.keys(env)) if (/^path$/i.test(key)) delete env[key];
    env.PATH = media;
  }
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + launchArgs + '"'], {
    cwd, env, input, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.ok(result.stdout, result.stderr);
  return { code: result.status, reply: JSON.parse(result.stdout) };
}

function work(args, input) {
  const output = launch(w, 'kb.cmd', [...args, '--json'], typeof input === 'string' ? input : JSON.stringify(input));
  assert.equal(output.code, 0, JSON.stringify(output.reply));
  return output.reply;
}

function query(request, code = 0) {
  const output = launch(access, 'kb-access.cmd', [], JSON.stringify(request), true);
  assert.equal(output.code, code, JSON.stringify(output.reply));
  return output.reply;
}

function commitRecords(rows) {
  for (const name of readdirSync(kb)) rmSync(join(kb, name));
  for (const row of rows) writeFileSync(join(kb, row.id + '.md'), '---\n' + JSON.stringify(row) + '\n---\n');
  return commit();
}

function commit() {
  git('add', '--', 'kb');
  git('commit', '-qm', 'synthetic approval fixture', '--allow-empty');
  return git('rev-parse', 'HEAD').toString().trim();
}

function writeSources(documents) {
  for (const name of readdirSync(s)) rmSync(join(s, name));
  for (const [name, text] of documents) writeFileSync(join(s, name), '# 东部设备领用\n\n' + text + '\n');
}

work(['init', '--config-file', '-', '--apply'], {
  format: 1, sources: [{ id: '材料', root: '../授权 来源', kind: 'directory' }],
  knowledge: { id: target, root: '../正式 知识', ref },
});

function install(snapshot, registration, { fresh = true, acceptance = [], day = at } = {}) {
  const root = join(offline, snapshot);
  if (fresh) mkdirSync(join(root, 'kb'), { recursive: true });
  const files = git('ls-tree', '-r', '--name-only', snapshot, 'kb').toString().trim().split('\n').map(path => {
    const bytes = git('show', snapshot + ':' + path);
    if (fresh) writeFileSync(join(root, path), bytes);
    return { path, sha256: sha256(bytes) };
  });
  const binding = { task: '取件-任务', at: day, registration, acceptance, activation: [] };
  writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({
    format: 1, targets: [{ id: target, root, snapshot, files, tasks: [binding] }],
  }));
}

const low = (op, snapshot, fields = {}) => ({ v: 1, requestId: 'p0-read', target, op, snapshot, ...fields });
const launchSuite = (snapshot, use, foundValues = values, invoke = query) => suite(invoke, {
  v: 'kb.consume/1', target, task: '取件-任务', requestId: 'p0-consume', snapshot, goal: '设备领用新增一种办理方式',
  changes: [{ item: capability, kind: '新增入口', from: '原办理路径', to: '新增办理路径', joins: [use] }],
  scope: [windowId, kioskId].map(id => ({ use: id, state: id === use ? '包含' : '不包含',
    owner: '专业应用负责人', reason: '原应用确认本次只调整所选入口' })),
  values: foundValues,
});

function table(response) {
  const content = response.items[0]?.content;
  assert.ok(content, JSON.stringify(response));
  const block = content.match(/\x60\x60\x60kb-clauses\r?\n([\s\S]+?)\r?\n\x60\x60\x60\s*$/);
  assert.ok(block, content);
  return JSON.parse(block[1]);
}

function statement(rule, disposition = 'use') {
  const { ref, event, state, when, premises, stateless, effect } = rule;
  return { ref, disposition, reason: '逐项对照获准原文与本次作用点',
    condition: { event, state, when, premises, stateless },
    effect, result: typeof effect === 'string' ? effect : JSON.stringify(effect, Object.keys(effect).sort()) };
}

function recordRows(rows) {
  return rows.map(row => ({ label: row.label, text: row.text, effect: row.effect, event: row.event,
    state: row.state, uses: [row.applies_to].flat().sort(), effective: row.effective, evidence: row.evidence }));
}

function planRows(plan) {
  return plan.findings.filter(row => row.rule).map(row => ({
    ...recordRows([row.rule])[0], relevant: row.relevant, applicability: row.applicability,
    required: row.required, missing: row.missingKeys,
  }));
}

function actualRows(check) {
  return { result: check.result, usable: check.usable, lost: check.lost, changed: check.changed.map(row => row.where),
    switched: check.switched, closed: check.closed, limited: check.limited, downstream: check.decided_downstream };
}

const e1Runs = new Map();

test('P0 dual-package caller and E1 production, low-level reads and actual artifact', t => {
  const workspaceMeta = JSON.parse(readFileSync(join(w, 'kit', 'version.json')));
  const accessMeta = JSON.parse(readFileSync(join(access, 'release.json')));
  assert.equal(workspaceMeta.role, 'workspace');
  assert.equal(accessMeta.role, 'access');
  assert.equal(workspaceMeta.version, accessMeta.version);
  assert.deepEqual(workspaceMeta.source, accessMeta.source);
  t.diagnostic(JSON.stringify({ version: accessMeta.version, source: accessMeta.source, archives: [
    ['kb-workspace.zip', sha256(readFileSync(workspaceZip))], ['kb-access.zip', sha256(readFileSync(accessZip))],
  ] }));

  for (const variant of ['只留等待', '同域冲突', '交付优先', '优先依据未取得', '分渠道']) {
    const { rows, documents } = e1(variant);
    const snapshot = commitRecords(rows);
    writeSources(documents);
    const task = work(['build', '--source', '材料', '--goal-file', '-'], '核对新办理方式适用的设备领用要求');
    const review = work(['review', task.task, '--at', at, '--values-file', '-'], values);
    const group = review.decisions.results.find(row => row.subject === application);
    assert.equal(review.baseline, snapshot);
    assert.ok(group?.result);

    install(snapshot);
    const get = low('page', snapshot, { object: capability });
    const page = query(get);
    assert.deepEqual(work(['ask', '--request-file', '-'], get), page);
    const list = query(low('list', snapshot));
    assert.ok(list.items.some(row => row.object === windowId && row.aliases.includes('柜台领用')));
    const evidence = query(low('evidence', snapshot, { ref: snapshot + '/evidence.wait' }));
    assert.ok(evidence.items.some(row => row.evidence.some(proof => proof.locator === '获准制度第 1 条')));
    const priority = list.items.some(row => row.object === 'decision.priority') ?
      query(low('page', snapshot, { object: 'decision.priority' })) : null;
    const clauses = table(page).clauses;
    const caller = launchSuite(snapshot, windowId);
    const plan = caller.prepare();
    const registration = caller.register();
    install(snapshot, registration, { fresh: false });
    const artifact = render(registration, registration.rules.map(rule => statement(rule)));
    const result = caller.verify('artifact', registration, artifact, '初稿-1');
    const check = actualRows(result.check);
    const planned = planRows(plan);
    const run = { group, plan, planned, priority, check };
    if (variant === '交付优先') {
      const outside = { ...values, channel: outsidePriority };
      const outsideReview = work(['review', task.task, '--at', at, '--values-file', '-'], outside);
      assert.equal(outsideReview.baseline, snapshot);
      const outsideGroup = outsideReview.decisions.results.find(row => row.subject === application);
      install(snapshot, undefined, { fresh: false });
      const outsideCaller = launchSuite(snapshot, windowId, outside);
      const outsidePlan = outsideCaller.prepare();
      const outsideRegistration = outsideCaller.register();
      install(snapshot, outsideRegistration, { fresh: false });
      const rules = clauses.filter(row => [row.applies_to].flat().includes(windowId));
      assert.ok([wait, handoff].every(effect => rules.some(rule => rule.effect === effect)));
      const outsideDraft = render({ ...outsideRegistration, rules }, rules.map(rule => statement(rule)));
      run.outside = {
        values: outside, signal: outsideGroup?.result?.signal, witness: outsideGroup?.overlap.detail.witnesses,
        prepare: planRows(outsidePlan), artifact: actualRows(outsideCaller
          .verify('artifact', outsideRegistration, outsideDraft, '预约窗口-初稿').check),
      };
    }
    e1Runs.set(variant, run);
    t.diagnostic(JSON.stringify({ variant, snapshot, production: { signal: group.result.signal,
      effect: group.result.detail.effect, overlap: group.overlap.detail.witnesses, pending: review.decisions.pending },
      low: { status: page.status, clauses: recordRows(clauses), priority: priority && {
        status: priority.status, gaps: priority.gaps } },
      prepare: { status: plan.status, next: plan.next?.kind, gaps: plan.gaps, rules: planned },
      artifact: check, outsidePriority: run.outside }));

    if (variant === '只留等待') {
      assert.equal(group.result.detail.effect, wait);
      assert.deepEqual(planned.filter(row => row.required && row.applicability === '适用')
        .map(row => row.effect).sort(), [wait, qualification].sort());
      assert.ok(clauses.some(row => row.effect === wait && row.effective?.authority === 'decision.wait'));
      assert.equal(check.usable, true);
      const { statements, ...actual } = JSON.parse(artifact);
      const missing = JSON.stringify({ ...actual, statements: statements.filter(row => row.effect !== wait) });
      for (const diff of [caller.verify('input', registration, missing, '输入-2'),
        caller.receive(registration, missing, '实收-2')]) {
        assert.equal(diff.check.usable, false);
        assert.ok(diff.check.lost.some(row => row.where === 'rule.wait/submit'));
      }
      assert.equal(query(low('page', 'not-this-snapshot', { object: capability }), 4).status, 'version_mismatch');
      assert.ok(!readdirSync(access).includes('.kb'));
    }
  }
});

const e2Runs = new Map();

test('P0 E2 actual source submission, merge, projection and selection of the kiosk', t => {
  const seedEvidence = { id: 'evidence.definition', type: 'Evidence', name: '入口登记',
    version: '2026-Q1', location: '入口登记第 1 条', evidence: [] };
  for (const [name, options] of [
    ['不同动作', {}], ['不同动作倒序', { reverse: true }], ['不同动作改名', { renamed: true }],
    ['同一动作', { sameAction: true }], ['同一动作倒序', { sameAction: true, reverse: true }],
    ['同一动作改名', { sameAction: true, renamed: true }],
  ]) {
    const order = options.reverse ? [e2Documents[1], e2Documents[0], e2Documents[2]] : e2Documents;
    const documents = order.map((row, index) => ({ ...row, path: index + '.md',
      text: (options.sameAction && { window: credentialResult, kiosk: scanResult }[row.id]) || row.text }));
    commitRecords([...subjects(seedEvidence.id), seedEvidence]);
    writeSources([...documents.map(row => [row.path, row.text + (options.sameAction && row.id !== 'shared' ?
      ' 只有已待领取的申请能够进入提交处理，没有申请记录时该动作不可达。' : '')]), ['入口.md', definitionText]]);
    const task = work(['build', '--source', '材料', '--goal-file', '-'], '核对窗口和柜机入口的专属与共同条件');
    const submitted = [];
    for (const row of documents) {
      const exit = task.inventory.find(exit => exit.kind === 'exit' && exit.path === row.path);
      assert.ok(exit?.evidence.length, JSON.stringify(task.inventory));
      const item = task.items.find(item => item.rows.includes(exit.id));
      const proof = work(['read', task.task, '--item', item.item, '--source', '材料', '--path', row.path, '--independent']);
      const claim = e2Candidate(row, exit, options);
      const [branch] = claim.detail.branches;
      if (options.sameAction && options.renamed && row.id !== 'shared') {
        claim.detail.applies_to = [windowId, kioskId];
        branch.applies_to = row.applies;
      }
      const on = claim.detail.controls;
      const inventory = [{ id: 'event', kind: 'event', by: 'read', name: branch.event, on,
        conditions: { region: { named: [values.region] } }, evidence: [proof.evidence] }];
      if (branch.state) inventory.push({ id: 'state', kind: 'state', by: 'read', name: '领取状态',
        owner: on, values: branch.state, evidence: [proof.evidence] });
      const cells = branch.state ? [{ id: 'no-record', event: branch.event, controls: on,
        state: ['NONE'], when: branch.when, answer: 'unreachable',
        why: '入口原文限定先有一笔待领取申请，无申请记录不进入提交处理', evidence: [proof.evidence] }] : undefined;
      work(['submit', task.task, '--item', item.item, '--file', '-'], {
        workspace: task.workspace, task: task.task, item: item.item, input: proof.input,
        revision: 0, claims: [claim], inventory, cells,
      });
      submitted.push({ label: row.id, event: claim.detail.branches[0].event, state: claim.detail.branches[0].state,
        uses: [row.applies].flat().sort(), effect: claim.detail.branches[0].effect, path: row.path, evidence: exit.evidence });
    }
    const review = work(['review', task.task]);
    const merged = review.changes.added.filter(row => row.after.type === 'BusinessRule').flatMap(({ after }) =>
      recordRows(after.claims.map(clause => ({ ...clause, applies_to: clause.applies_to ?? after.applies_to }))));
    assert.ok(merged.length);
    const prepared = launch(w, 'kb.cmd', ['prepare', task.task, '--json']);
    const outcome = { submitted, merged, conflicts: review.changes.conflicts.map(row => ({
      kind: row.kind, before: row.before?.label, after: row.after?.label,
    })), preparePatch: { code: prepared.code, result: prepared.reply.result },
    plan: null, checked: null };
    if (prepared.code === 0) {
      git('apply', '--check', join(w, prepared.reply.patch));
      git('apply', join(w, prepared.reply.patch));
      const snapshot = commit();
      assert.equal(work(['status', task.task]).adoption.result, 'visible');
      install(snapshot);
      const get = low('page', snapshot, { object: capability });
      const page = query(get);
      assert.deepEqual(work(['ask', '--request-file', '-'], get), page);
      const caller = launchSuite(snapshot, kioskId, { ...values, channel: '柜机', use: kioskId,
        event: options.sameAction ? values.event : '扫码' });
      const plan = caller.prepare();
      const registration = caller.register();
      const differentAction = launchSuite(snapshot, kioskId,
        { ...values, channel: '柜机', use: kioskId, event: '核证' }).prepare();
      const sharedAction = launchSuite(snapshot, kioskId,
        { ...values, channel: '柜机', use: kioskId, event: '资格核对' }).prepare();
      install(snapshot, registration, { fresh: false });
      const own = table(page).clauses.filter(rule => [options.sameAction ? scanResult : scan, shared].includes(rule.text));
      // The actual draft follows the original documents and has no unsupported window requirement.
      const draft = render({ ...registration, rules: own }, own.map(rule => statement(rule,
        rule.text === shared ? 'pending' : 'use')));
      const verification = caller.verify('artifact', registration, draft, '柜机稿-1');
      Object.assign(outcome, { snapshot, low: { status: page.status, clauses: recordRows(table(page).clauses) },
        plan: { status: plan.status, rules: planRows(plan), gaps: plan.gaps },
        kioskCredential: planRows(differentAction).find(row => row.text === credential),
        kioskQualification: planRows(sharedAction).find(row => row.text === shared),
        checked: actualRows(verification.check) });
    }
    e2Runs.set(name, outcome);
    t.diagnostic(JSON.stringify({ name, inputK: review.baseline, ...outcome }));
  }
});

test('P0 target E1: the overlapping incompatible requirements cannot both authorize the artifact', () => {
  const conflict = e1Runs.get('同域冲突');
  assert.equal(conflict.group.result.signal, 'incompatible_effects');
  assert.ok(conflict.group.overlap.detail.witnesses.length);
  assert.equal(conflict.check.usable, false);
  assert.ok(conflict.planned.some(row => row.effect === qualification && row.applicability === '适用'));
});

test('P0 target E1: priority changes only the approved overlap and unavailable proof remains distinct', () => {
  const approved = e1Runs.get('交付优先');
  const incomplete = e1Runs.get('优先依据未取得');
  assert.equal(approved.group.result.detail.effect, handoff);
  assert.equal(incomplete.priority.status, 'partial');
  assert.notEqual(incomplete.group.result.detail.effect, handoff);
  assert.ok(approved.planned.some(row => row.effect === wait && row.relevant.includes(windowId)));
  assert.deepEqual(approved.planned.filter(row => row.required && row.applicability === '适用')
    .map(row => row.effect).sort(), [handoff, qualification].sort());
  assert.equal(incomplete.check.usable, false);
});

test('P0 target E1: the same knowledge does not authorize both outcomes outside priority', () => {
  const outside = e1Runs.get('交付优先').outside;
  assert.equal(outside.signal, 'incompatible_effects');
  assert.ok(outside.witness.some(row => row.values.channel.includes(outsidePriority) &&
    row.values.use.includes(windowId) && row.values.region.includes(values.region) &&
    row.values.state.includes(values.state) && row.values.event.includes(values.event)));
  assert.equal(outside.artifact.usable, false);
});

test('P0 target E1: changing applies_to alone leaves only the window effect for this use', () => {
  const disjoint = e1Runs.get('分渠道');
  assert.equal(disjoint.group.result.detail.effect, handoff);
  assert.ok(disjoint.planned.some(row => row.effect === wait && !row.relevant.includes(windowId)));
});

const expected = (first, second) => [[first, [windowId]], [second, [kioskId]], [shared, [kioskId, windowId]]].sort();
const byUses = rows => rows.map(row => [row.text, row.uses]).sort();
test('P0 target E2: the merge and views preserve each distinct action and the shared clause in every order', () => {
  for (const key of ['不同动作', '不同动作倒序', '不同动作改名']) {
    const result = e2Runs.get(key);
    assert.deepEqual(result.conflicts, [], key);
    assert.deepEqual(byUses(result.merged), expected(credential, scan), key);
    assert.deepEqual(byUses(result.low.clauses), expected(credential, scan), key);
    const windowRule = result.plan.rules.find(row => row.text === credential);
    assert.ok(!windowRule.relevant.includes(kioskId) && windowRule.applicability === '排除' && !windowRule.required, key);
    assert.equal(result.kioskCredential.applicability, '排除', key);
    assert.equal(result.kioskQualification.applicability, '适用', key);
    assert.ok(!result.checked.lost.length && !result.checked.switched.length, key);
  }
});

test('P0 target E2: same action and state do not conflict across disjoint uses or lose either result', () => {
  for (const key of ['同一动作', '同一动作倒序', '同一动作改名']) {
    const result = e2Runs.get(key);
    assert.deepEqual(result.conflicts, [], key);
    assert.deepEqual(byUses(result.merged), expected(credentialResult, scanResult), key);
    assert.equal(result.preparePatch.result, 'prepared', key);
    assert.deepEqual(byUses(result.low.clauses), expected(credentialResult, scanResult), key);
    assert.equal(result.checked.usable, true, key);
  }
});

const registerProof = { id: 'evidence.definition', type: 'Evidence', name: '入口登记',
  version: '2026-Q1', location: '入口登记第 1 条', evidence: [] };
const structuredInput = { ...values, state: 'NONE', binding: 'ACTIVE',
  stage: 'local_completion', time_basis: 'submitted_at', zone: 'Asia/Shanghai' };

function semanticKnowledge(rows) {
  const snapshot = commitRecords([...subjects(registerProof.id), registerProof, ...rows]);
  writeSources([['入口.md', definitionText], ['结果.md', '按已登记的策略标记、风险和办理渠道确定本地受理结果。']]);
  install(snapshot);
  return { snapshot, task: work(['build', '--source', '材料', '--goal-file', '-'], '核对领用处理与例外') };
}

const structuredKnowledge = options => semanticKnowledge(structuredRules(options));

function production(task, input, day = at) {
  return work(['review', task.task, '--values-file', '-', '--at', day], input).decisions;
}

test('P2 structured knowledge yields the same approved outcomes in both applications for eight points', async t => {
  const { snapshot, task } = structuredKnowledge({ observed: true });
  const { assemble } = await import(pathToFileURL(join(w, 'kit/api/workspace.mjs')).href);
  const { provider } = await import(pathToFileURL(join(w, 'kit/access/provider.mjs')).href);
  const invoke = assemble(w, { version: 'fixture', provider: provider([{ id: target, ref, root: k,
    tasks: [{ task: '取件-任务', at, acceptance: [], activation: [] }] }]) });
  const rows = [];
  for (const channel of ['APP', 'MINI']) for (const risk of ['NORMAL', 'HIGH']) for (const policy of ['REUSABLE', 'OTHER']) {
    const input = { ...structuredInput, channel, risk, policy_result: policy };
    const expectation = risk === 'NORMAL' && policy === 'REUSABLE' ? resultAt.open : resultAt.defer;
    const review = production(task, input);
    const current = review.results.find(row => row.subject === application).result;
    const plan = launchSuite(snapshot, windowId, input).prepare();
    const previous = plan.findings.find(row => row.rule?.id === 'reuse');
    const outcomes = current.detail.outcomes;
    rows.push({ channel, risk, policy, production: outcomes.map(({ slot, value }) => ({ slot, value })),
      consumer: plan.findings.filter(row => row.rule?.kind === 'requirement').map(row => [row.rule.id, row.applicability]),
      deviations: review.deviations.map(row => row.slot).sort() });
    assert.equal(current.signal, 'determined', JSON.stringify(current));
    assert.deepEqual(Object.fromEntries(outcomes.map(row => [row.slot, row.value])), expectation);
    const winner = plan.findings.find(row => row.rule?.kind === 'requirement' && row.applicability === '适用');
    assert.deepEqual(winner?.rule.effect, expectation, JSON.stringify(plan.gaps));
    assert.deepEqual(winner.dispositions[0].authorized.sort(), Object.keys(expectation).sort());
    if (channel === 'APP' && risk === 'NORMAL' && policy === 'REUSABLE') {
      const assembled = launchSuite(snapshot, windowId, input,
        request => invoke(['ask', '--request-file', '-'], JSON.stringify(request))).prepare();
      assert.deepEqual(assembled, plan);
    }
    if (risk === 'HIGH' && policy === 'REUSABLE') {
      assert.equal(previous.applicability, '已被覆盖');
      assert.deepEqual(review.deviations.map(row => row.slot).sort(), Object.keys(expectation).sort());
    }
  }
  t.diagnostic(JSON.stringify({ snapshot, rows }));
});

test('P2 one approved result does not authorize the others in input, artifact or reception', t => {
  const { snapshot, task } = structuredKnowledge({ returnOnly: true });
  const input = { ...structuredInput, channel: 'MINI', risk: 'HIGH', policy_result: 'REUSABLE' };
  const plan = launchSuite(snapshot, windowId, input);
  const prepared = plan.prepare();
  const registration = plan.register();
  const required = prepared.findings.find(row => row.rule?.id === 'high');
  assert.deepEqual(required.dispositions[0].authorized, ['returns']);
  assert.deepEqual(production(task, input).results[0].result.detail.outcomes.map(row => row.slot), ['returns']);
  const pending = registration.rules.filter(row => row.ref !== required.rule.ref)
    .map(rule => ({ ...resultStatement(rule, ['returns']), disposition: 'pending' }));
  const acceptance = { id: '核对返回', relies_on: required.rule.ref, slot: 'returns', kind: 'test',
    assumes: 'PENDING', scope, purpose: '正式验收' };
  install(snapshot, registration, { fresh: false, acceptance: [acceptance.id] });
  const actual = render(registration, [resultStatement(required.rule, ['returns']), ...pending], [acceptance]);
  const checked = plan.verify('artifact', registration, actual, '只验返回');
  assert.equal(checked.check.usable, true, JSON.stringify(checked.check));
  const addition = render(registration, [resultStatement(required.rule, ['returns', 'request']), ...pending], [acceptance]);
  for (const reply of [
    plan.verify('input', registration, addition, '多写请求'),
    plan.verify('artifact', registration, addition, '多写请求'),
    plan.receive(registration, addition, '实收多写请求'),
  ]) {
    assert.equal(reply.check.usable, false);
    assert.ok(reply.check.closed.some(row => row.where === '办理设计/处理分支/request'), JSON.stringify(reply.check));
  }
  const otherBasis = resultStatement(required.rule, ['returns']);
  otherBasis.results[0].basis = [pending[0].ref];
  const mismatched = plan.verify('artifact', registration, render(registration, [otherBasis, ...pending], [acceptance]), '错条款');
  assert.ok(mismatched.check.changed.some(row => row.where === '办理设计/处理分支/returns'));
  const expired = structuredKnowledge({ cutoff: at });
  const onCutoff = production(expired.task, input).results[0].result;
  assert.equal(onCutoff.signal, 'uncovered');
  const noEarlierDate = launchSuite(expired.snapshot, windowId, input).prepare();
  assert.equal(noEarlierDate.findings.find(row => row.rule?.id === 'high').applicability, '排除');
  const unsupported = structuredKnowledge({ wrongRevision: true });
  assert.deepEqual(production(unsupported.task, input).results, []);
  const noApproval = launchSuite(unsupported.snapshot, windowId, input).prepare();
  assert.ok(noApproval.findings.find(row => row.rule?.id === 'high').missingKeys.includes('批准依据'));
  t.diagnostic(JSON.stringify({ snapshot, approved: 'returns', cutoff: at, outcome: checked.check.result }));
});

test('P2 condition evaluation keeps unknown, units and incompatible result slots distinct', async () => {
  const { evaluate, intersect } = await import(pathToFileURL(join(w, 'kit/knowledge/judgment/conditions.mjs')).href);
  const { decide } = await import(pathToFileURL(join(access, 'kit/knowledge/judgment/decide.mjs')).href);
  const { incompatible, normalizeEffect } = await import(pathToFileURL(join(w, 'kit/knowledge/model/semantics.mjs')).href);
  const condition = { all: [{ active: false }, { any: [{ available: 0 }, { not: { suspended: true } }] },
    { allowance: { op: 'lte', value: 8, unit: '件' } }] };
  const facts = { active: false, available: 0, allowance: { value: 8, unit: '件' } };
  assert.equal(evaluate(condition, facts).state, 'yes');
  assert.equal(evaluate(condition, { ...facts, available: 1 }).state, 'unknown');
  assert.equal(evaluate(condition, { ...facts, allowance: { value: 8, unit: '箱' } }).state, 'unknown');
  assert.equal(evaluate(condition, { ...facts, allowance: { value: 9, unit: '件' } }).state, 'no');
  assert.equal(intersect({ all: [{ available: [0, 1] }, { not: { available: 1 } }] }).examples[0].available[0], 0);
  assert.equal(intersect({ all: [{ allowance: { op: 'lte', value: 8, unit: '件' } },
    { allowance: { op: 'gt', value: 8, unit: '件' } }] }).state, 'no');
  assert.deepEqual(incompatible(normalizeEffect({ state: 'keep', request: false }, false),
    normalizeEffect({ state: { copy: 'archived_state' }, returns: 'PENDING' }, false)), ['state']);
  assert.deepEqual(incompatible({ request: false }, { request: false }, 'must', 'must_not'), ['request']);
  const rule = { kind: 'requirement', controls: application, scope, evidence: ['proof'], when: {}, structured: true,
    effective: { scope, authority: 'approved', from: '2026-01-01' } };
  const base = { ...rule, id: 'base', effect: { request: false, returns: 'PEEK' } };
  const special = { ...rule, id: 'special', effect: { request: true, returns: 'PRINT' } };
  const order = { id: 'hold', over: 'special', under: 'base', scope, when: {}, slots: ['request'],
    from: '2026-01-01', evidence: ['proof'], verified: true };
  const resolution = decide([base, special], [order], { at });
  assert.deepEqual(resolution.disputes[0].slots, ['returns']);
  assert.deepEqual(resolution.values.map(row => [row.id, row.slot, row.value]), [['special', 'request', true]]);
  const cyclic = decide([base, special], [order, { ...order, id: 'return', over: 'base', under: 'special' }], { at });
  assert.deepEqual(cyclic.cycles, [{ ids: ['base', 'special'], slot: 'request' }]);
  const incomplete = decide([base, special], [], { at, coverage: 'limited' });
  assert.equal(incomplete.disputes.length, 0);
  assert.deepEqual(incomplete.undecided.flatMap(row => row.slots).sort(), ['request', 'returns']);
  const namedElsewhere = { ...special, scope: '另一份区域登记', effective: { ...rule.effective, scope: '另一份区域登记' } };
  assert.deepEqual(decide([base, namedElsewhere], [], { at }).disputes.flatMap(row => row.slots).sort(), ['request', 'returns']);
  assert.equal(decide([base, { ...namedElsewhere, stage: '发放后' }], [], { at }).disputes.length, 0);
});

test('P2 a private type and relationship advance only through the installed glossary', () => {
  commitRecords([...subjects(registerProof.id), registerProof]);
  const sourcePath = '适配.md';
  const sourceConfig = join(w, 'kb.sources.json');
  writeSources([[sourcePath, '预约窗口调用设备领用服务，回执仅记录窗口接收。']]);
  function candidate() {
    const task = work(['build', '--source', '材料', '--goal-file', '-'], '预约窗口与设备领用的关系');
    const item = task.next.item;
    const proof = work(['read', task.task, '--item', item, '--source', '材料', '--path', sourcePath, '--independent']);
    const evidence = [proof.evidence];
    const shape = (subject, type) => ({ subject, kind: 'observation', form: 'object', scope, text: subject, evidence,
      detail: { type, name: subject, identity: { namespace: 'controlled-fixture', key: subject, period: '2026' } } });
    const link = subject => ({ subject, kind: 'observation', form: 'link', scope, text: '窗口调用领用服务', evidence,
      detail: { rel: 'desk:uses-service', to: 'service' } });
    work(['submit', task.task, '--item', item, '--file', '-'], {
      workspace: task.workspace, task: task.task, item, revision: 0, input: proof.input,
      claims: [shape('预约点', 'desk:Pickup'), shape('登记对象', 'BusinessObject'), shape('service', 'Capability'),
        link('预约点'), link('登记对象')],
    });
    return { task, changes: work(['review', task.task]).changes };
  }
  const unmapped = candidate();
  assert.ok(unmapped.changes.pending.some(row => row.includes('对象类型未获受管词表定义')));
  assert.ok(!unmapped.changes.added.some(row => row.after.links?.length));
  writeFileSync(sourceConfig, JSON.stringify({ format: 1, version: 'managed', sources: [
    { id: '材料', version: 'read-1', paths: [sourcePath] },
  ], semantics: { version: 'desk/1', types: { 'desk:Pickup': 'Scenario' },
    relations: { 'desk:uses-service': { as: 'uses', from: ['Scenario'], to: ['Capability'] } } } }));
  try {
    const mapped = candidate();
    const scenario = mapped.changes.added.find(row => row.after.name === '预约点').after;
    assert.equal(scenario.type, 'Scenario');
    assert.equal(scenario.links[0].rel, 'uses');
    assert.deepEqual(scenario.links[0].term, { version: 'desk/1', name: 'desk:uses-service' });
    assert.ok(mapped.changes.pending.some(row => row.includes('关系性质或端点范围未获受管词表定义')));
    assert.ok(!mapped.changes.added.find(row => row.after.name === '登记对象').after.links?.length);
    const prepared = work(['prepare', mapped.task.task]);
    git('apply', join(w, prepared.patch));
    const snapshot = commit();
    install(snapshot);
    const cap = mapped.changes.added.find(row => row.after.type === 'Capability').id;
    assert.ok(table(query(low('page', snapshot, { object: cap }))).usage.some(row => row.use === scenario.id));
  } finally {
    rmSync(sourceConfig);
  }
});

test('P2 a new source revision does not replace an old value without an explicit stable field reference', t => {
  commitRecords([...subjects(registerProof.id), registerProof]);
  const path = '借用手册.md';
  function suggest(value, replaces) {
    writeSources([[path, '本馆设备手册每次最多借用 ' + value + ' 册。']]);
    const task = work(['build', '--source', '材料', '--goal-file', '-'], '检查每次借用的上限');
    const item = task.next.item;
    const proof = work(['read', task.task, '--item', item, '--source', '材料', '--path', path, '--independent']);
    work(['submit', task.task, '--item', item, '--file', '-'], {
      workspace: task.workspace, task: task.task, item, revision: 0, input: proof.input,
      claims: [{ subject: application, form: 'field', kind: 'document', scope, text: '借用上限见手册',
        evidence: [proof.evidence], detail: { name: '借用上限', value, unit: '册', replaces } }],
    });
    return { task, review: work(['review', task.task]) };
  }
  function adopt(task) {
    const prepared = work(['prepare', task.task]);
    git('apply', join(w, prepared.patch));
    const snapshot = commit();
    assert.equal(work(['status', task.task]).adoption.result, 'visible');
    return snapshot;
  }
  const first = suggest(6);
  const oldField = first.review.changes.modified.find(row => row.id === application).after.fields[0];
  const original = adopt(first.task);
  const unrelatedRevision = suggest(8);
  assert.equal(unrelatedRevision.review.changes.conflicts[0].kind, 'field');
  assert.equal(launch(w, 'kb.cmd', ['prepare', unrelatedRevision.task.task, '--json']).reply.result, 'stale_input');
  const authorizedChange = suggest(8, oldField.id);
  const newField = authorizedChange.review.changes.modified.find(row => row.id === application).after.fields[0];
  assert.deepEqual([newField.id, newField.value, newField.unit], [oldField.id, 8, '册']);
  assert.notDeepEqual(newField.evidence, oldField.evidence);
  const current = adopt(authorizedChange.task);
  for (const [snapshot, value] of [[original, 6], [current, 8]]) {
    install(snapshot);
    assert.ok(query(low('page', snapshot, { object: application })).items[0].content.includes('借用上限 ' + value + ' 册'));
  }
  t.diagnostic(JSON.stringify({ original, current, field: oldField.id, rejected: unrelatedRevision.review.changes.conflicts[0].kind }));
});

test('P2 a flattened legacy page keeps ambiguity without suppressing a separate complete rule', () => {
  const { rows } = e1('只留等待');
  const legacy = structuredClone(rows.find(row => row.id === 'rule.wait'));
  legacy.id = 'legacy.flattened';
  legacy.name = '旧版用途记录';
  legacy.applies_to = [windowId, kioskId];
  legacy.claims = [...legacy.claims, { ...legacy.claims[0], id: 'second', label: '第二条要求', effect: handoff }];
  const snapshot = commitRecords([...rows.filter(row => row.id !== 'rule.wait'), legacy]);
  install(snapshot);
  const response = launchSuite(snapshot, kioskId, { ...values, use: kioskId, channel: '柜机' }).prepare();
  const uncertain = response.findings.filter(row => row.rule?.ref.includes('/legacy.flattened/'));
  assert.equal(uncertain.length, 2);
  assert.ok(uncertain.every(row => row.applicability === '待定' &&
    row.missingKeys.includes('旧页未分别登记条款的适用用途')));
  assert.equal(response.findings.find(row => row.rule?.effect === qualification).applicability, '适用');
});

const samePoint = { ...structuredInput, channel: 'MINI', risk: 'NORMAL', policy_result: 'REUSABLE' };
const issue = rows => rows.find(row => row.id === 'rule.issue');
const ruleById = (plan, ref) => plan.findings.find(row => row.rule?.ref.endsWith('/' + ref));
const legacyDecisions = () => e1('同域冲突').rows.filter(row => !subjects('any').some(subject => subject.id === row.id) &&
  !['rule.qualification', 'decision.qualification', 'evidence.qualification', 'evidence.definition'].includes(row.id));

function legacyEffect(rows, waiting = resultAt.defer.returns, handoff = resultAt.open.returns, sameState = false) {
  for (const [id, returns, state] of [
    ['rule.wait', waiting, 'PENDING'], ['rule.handoff', handoff, sameState ? 'PENDING' : 'OPEN'],
  ]) {
    const clause = rows.find(row => row.id === id).claims[0];
    clause.effect = { state, returns, sends: [] };
    clause.state = ['NONE'];
  }
  return rows;
}

function priorityRecord({ scopeUses, slots = ['returns'], structured = false } = {}) {
  return { id: 'decision.prefer', name: '受管优先', type: 'Decision', status: 'approved', authority: '登记授权方',
    scope, from: '2026-01-01', evidence: ['evidence.handoff'], applies_to: scopeUses, slots, when: { region: values.region },
    over: structured ? 'rule.issue/reuse@1' : 'rule.handoff/submit', under: 'rule.wait/submit' };
}

test('P2 review 1: an unknown competing condition blocks only the disputed outcomes', async () => {
  const rows = structuredRules({ observed: true });
  delete issue(rows).within.risk;
  const observed = rows.find(row => row.id === 'rule.actual');
  delete observed.within.risk;
  observed.claims[0].when = { policy_result: 'REUSABLE' };
  observed.claims[0].effect = resultAt.defer;
  const open = { ...samePoint };
  delete open.risk;
  const compare = (snapshot, foundValues) => suite(query, {
    v: 'kb.consume/1', target, task: '取件-任务', requestId: 'p2-risk', snapshot, goal: '只修改正常复用条款',
    changes: [{ item: 'rule.issue/reuse', kind: '结果', from: '原结果', to: '拟采用' }],
    scope: [{ use: windowId, state: '包含', owner: '专业应用', reason: '仅调整窗口' }],
    values: foundValues,
  });
  const { snapshot, task } = semanticKnowledge(rows);
  const review = production(task, open);
  assert.equal(review.results[0].result.signal, 'conditions_missing');
  assert.deepEqual(review.results[0].result.detail.outcomes, []);
  assert.deepEqual(review.deviations, []);
  const caller = compare(snapshot, open);
  const planned = caller.prepare();
  const reuse = ruleById(planned, 'rule.issue/reuse');
  const alternative = ruleById(planned, 'rule.issue/high');
  assert.equal(reuse.applicability, '待定');
  assert.equal(alternative.required, true);
  const original = caller.register();
  install(snapshot, original, { fresh: false });
  const draft = render({ ...original, rules: [reuse.rule] }, [resultStatement(reuse.rule, Object.keys(resultAt.open))]);
  assert.equal(caller.verify('input', original, draft, '缺风险的输入').check.usable, false);
  assert.equal(production(task, samePoint).results[0].result.signal, 'determined');
  assert.equal(ruleById(compare(snapshot, samePoint).prepare(), 'rule.issue/reuse').applicability, '适用');
  issue(rows).claims.find(claim => claim.id === 'high').approval.authority = 'absent';
  const unsigned = semanticKnowledge(rows);
  assert.equal(production(unsigned.task, open).results[0].result.signal, 'determined');
  assert.equal(ruleById(compare(unsigned.snapshot, open).prepare(), 'rule.issue/reuse').applicability, '适用');

  const { decide } = await import(pathToFileURL(join(w, 'kit/knowledge/judgment/decide.mjs')).href);
  const common = { kind: 'requirement', scope, controls: application, evidence: ['proof'],
    effective: { scope, authority: 'independent', from: '2026-01-01' } };
  const uncovered = decide([
    { ...common, id: 'known', when: {}, effect: { returns: 'PENDING' } },
    { ...common, id: 'independent', when: { risk: 'HIGH' }, effect: { request: true } },
  ], [], { at, values: open });
  assert.deepEqual(uncovered.undecided, []);
  assert.deepEqual(uncovered.values.map(row => row.slot), ['returns']);
});

test('P2 review 2: mixed record formats compare the same state and return, with only approved priority slots', () => {
  const modern = structuredRules({ withPriority: false });
  issue(modern).claims = issue(modern).claims.filter(row => row.id === 'reuse');
  const legacy = legacyEffect(legacyDecisions()).filter(row => row.id !== 'rule.handoff');
  for (const withPriority of [false, true]) {
    const { snapshot, task } = semanticKnowledge([...modern, ...legacy, ...(withPriority ? [priorityRecord({ structured: true })] : [])]);
    const review = production(task, samePoint);
    assert.equal(review.results.length, 1);
    assert.equal(review.results[0].result.signal, 'incompatible_effects');
    assert.deepEqual(review.results[0].result.detail.conflicts.flatMap(row => row.slots).sort(),
      withPriority ? ['state'] : ['returns', 'state']);
    const caller = launchSuite(snapshot, windowId, samePoint);
    const plan = caller.prepare();
    assert.equal(plan.status, 'partial');
    const registration = caller.register();
    install(snapshot, registration, { fresh: false });
    const draft = render(registration, registration.rules.map(rule =>
      rule.structured ? resultStatement(rule, Object.keys(resultAt.open)) : statement(rule)));
    assert.equal(caller.verify('artifact', registration, draft, '混合格式稿').check.usable, false);
    if (withPriority) {
      const covered = ruleById(plan, 'rule.wait/submit').dispositions[0].covered;
      assert.deepEqual(covered, ['returns']);
    }
  }
});

test('P2 review 3: a v1 whole-rule use cannot adopt unapproved or covered slots', () => {
  for (const withPriority of [false, true]) {
    const rows = legacyEffect(legacyDecisions(), 'WAIT', 'CONFIRM', true);
    if (withPriority) rows.push(priorityRecord());
    else {
      rows.find(row => row.id === 'decision.wait').slots = ['returns'];
      rows.splice(rows.findIndex(row => row.id === 'rule.handoff'), 1);
    }
    const { snapshot } = semanticKnowledge(rows);
    const caller = launchSuite(snapshot, windowId, samePoint);
    const plan = caller.prepare();
    const registration = caller.register();
    install(snapshot, registration, { fresh: false });
    const targetRule = ruleById(plan, withPriority ? 'rule.handoff/submit' : 'rule.wait/submit').rule;
    const accepted = resultStatement(targetRule, ['returns']);
    accepted.condition = statement(targetRule).condition;
    const whole = render(registration, registration.rules.map(rule => statement(rule)));
    const rejected = caller.verify('artifact', registration, whole, '旧式整条使用').check;
    assert.equal(rejected.usable, false);
    assert.ok(rejected.closed.some(row => row.where === 'rule.wait/submit'));
    const allowed = render(registration, registration.rules.map(rule => rule.ref === targetRule.ref ? accepted : statement(rule, 'pending')));
    assert.equal(caller.verify('artifact', registration, allowed, '只采用有权返回').check.usable, true);
  }
});

test('P2 review 5: approve and prioritize through a capability without widening an empty scope', () => {
  const rows = legacyEffect(legacyDecisions());
  rows.find(row => row.id === 'rule.wait').applies_to = capability;
  rows.find(row => row.id === 'decision.wait').applies_to = capability;
  rows.push(priorityRecord({ scopeUses: capability, slots: ['state', 'returns', 'sends'] }));
  const { task, snapshot } = semanticKnowledge(rows);
  assert.deepEqual(JSON.parse(production(task, samePoint).results[0].result.detail.effect),
    { state: 'OPEN', returns: 'OPEN', sends: [] });
  const plan = launchSuite(snapshot, windowId, samePoint).prepare();
  assert.ok(ruleById(plan, 'rule.wait/submit').dispositions[0].covered.includes('returns'));
  const outside = production(task, { ...samePoint, use: 'scenario.outside' }).results[0].result;
  assert.equal(outside.signal, 'uncovered');
  const wider = structuredClone(rows);
  for (const row of wider.filter(row => ['rule.wait', 'rule.handoff'].includes(row.id))) {
    row.applies_to = [windowId, kioskId, 'scenario.outside'];
  }
  delete wider.find(row => row.id === 'decision.wait').applies_to;
  wider.push({ id: 'scenario.outside', type: 'Scenario', name: '另一个办理用途', evidence: [registerProof.id] });
  const outsidePriority = semanticKnowledge(wider);
  assert.equal(production(outsidePriority.task, { ...samePoint, use: 'scenario.outside' }).results[0].result.signal,
    'incompatible_effects');
  const without = rows.filter(row => row.id !== 'decision.prefer' && row.id !== 'rule.handoff');
  for (const applies of [[], ['']]) {
    without.find(row => row.id === 'decision.wait').applies_to = applies;
    const blank = semanticKnowledge(without);
    assert.equal(production(blank.task, samePoint).results[0].result.signal, 'uncovered');
    assert.equal(ruleById(launchSuite(blank.snapshot, windowId, samePoint).prepare(), 'rule.wait/submit').applicability, '排除');
  }
  without.find(row => row.id === 'decision.wait').applies_to = capability;
  const waiting = without.find(row => row.id === 'rule.wait').claims[0];
  waiting.applies_to = kioskId;
  waiting.within = { use: windowId };
  const disjoint = semanticKnowledge(without);
  assert.equal(production(disjoint.task, samePoint).results[0].result.signal, 'uncovered');
  assert.equal(ruleById(launchSuite(disjoint.snapshot, windowId, samePoint).prepare(), 'rule.wait/submit').applicability, '排除');
});

test('P2 review 6: declared approval and rule windows intersect with the signed decision', async () => {
  const { approvals, ruleInput } = await import(pathToFileURL(join(w, 'kit/knowledge/projection/clauses.mjs')).href);
  const { applicability } = await import(pathToFileURL(join(access, 'kit/knowledge/judgment/decide.mjs')).href);
  const rows = structuredRules({ withPriority: false });
  const page = issue(rows);
  const claim = page.claims[0];
  claim.approval.from = '2026-02-01';
  claim.approval.until = '2026-03-01';
  rows.find(row => row.id === claim.approval.authority).until = '2026-02-26';
  const check = at => applicability(ruleInput(page, claim, approvals(rows).approve(page, claim)), { at, values: samePoint }).state;
  assert.equal(check('2026-01-15'), 'excluded');
  assert.equal(check('2026-02-01'), 'hit');
  assert.equal(check('2026-02-26'), 'excluded');
  assert.equal(check('2026-03-01'), 'excluded');
  assert.equal(check('2026-04-01'), 'excluded');
  claim.approval.until = null;
  assert.equal(check('2026-02-15'), 'unknown');
  delete claim.approval.until;
  delete rows.find(row => row.id === claim.approval.authority).until;
  delete claim.valid.until;
  assert.equal(check('2026-02-15'), 'unknown');
  claim.valid.until = 'open';
  claim.when = {};
  assert.equal(check('2026-02-15'), 'unknown');
  claim.when = { always: true };
  assert.equal(check('2026-02-15'), 'hit');
});

test('P2 review 7: a permission and a prohibition over the same result require resolution', async () => {
  const { decide } = await import(pathToFileURL(join(access, 'kit/knowledge/judgment/decide.mjs')).href);
  const rule = { kind: 'requirement', controls: application, scope, when: {},
    effective: { scope, authority: 'approved', from: '2026-01-01' }, evidence: ['proof'] };
  const permissive = { ...rule, id: 'permission', modality: 'may', effect: { request: true } };
  const denial = { ...rule, id: 'prohibition', modality: 'must_not', effect: { request: true } };
  const independent = { ...rule, id: 'display', modality: 'may', effect: { returns: 'PENDING' } };
  const mixed = decide([permissive, denial, independent], [], { at });
  assert.deepEqual(mixed.undecided, [{ ids: ['permission', 'prohibition'], slots: ['request'], why: 'comparability' }]);
  assert.deepEqual(mixed.values.map(row => [row.id, row.modality]), [['display', 'may']]);
  const order = { id: 'over', over: 'prohibition', under: 'permission', authority: 'signed', scope,
    from: '2026-01-01', slots: ['request'], when: {}, verified: true, evidence: ['proof'] };
  const settled = decide([permissive, denial, independent], [order], { at });
  assert.deepEqual(settled.undecided, []);
  assert.ok(settled.values.some(row => row.id === 'prohibition' && row.modality === 'must_not'));

  const rows = legacyDecisions();
  const [permission, prohibition] = ['rule.wait', 'rule.handoff'].map(id => rows.find(row => row.id === id).claims[0]);
  permission.modality = 'may';
  prohibition.modality = 'must_not';
  permission.effect = prohibition.effect = { request: true };
  const { snapshot, task } = semanticKnowledge(rows);
  assert.equal(production(task, values).results[0].result.state, 'partial');
  const caller = launchSuite(snapshot, windowId);
  assert.equal(caller.prepare().status, 'partial');
  const registration = caller.register();
  install(snapshot, registration, { fresh: false });
  const actual = render(registration, registration.rules.map(rule => {
    const result = statement(rule);
    return { ...result, condition: { ...result.condition, modality: rule.modality } };
  }));
  const verified = caller.verify('artifact', registration, actual, '同时采用允许与禁止').check;
  assert.equal(verified.usable, false);
  assert.deepEqual(verified.changed, []);
  assert.ok(verified.closed.length);
});

test('P2 return R1: a verified unconditional winner is usable while the covered antecedent is unknown', () => {
  const contrast = structuredClone(structuredRules({ observed: true }));
  issue(contrast).claims.find(row => row.id === 'high').when = { risk: 'HIGH' };
  delete issue(contrast).within.policy_result;
  const observed = contrast.find(row => row.id === 'rule.actual');
  delete observed.within.policy_result;
  observed.claims[0].when = { risk: 'HIGH' };
  const highRisk = { ...samePoint, risk: 'HIGH' };
  delete highRisk.policy_result;
  const attempt = (snapshot, foundValues = highRisk) => suite(query, {
    v: 'kb.consume/1', target, task: '取件-任务', requestId: 'p2r1', snapshot, goal: '核实高风险办理方式',
    scope: [windowId, kioskId].map(use => ({ use, state: use === windowId ? '包含' : '不包含',
      owner: '专业应用', reason: '本次只核对窗口' })),
    changes: [{ item: 'rule.issue/high', kind: '结果', from: '原结果', to: '核对高风险条款' }], values: foundValues,
  });
  for (const [variant, alter] of [
    ['有效', () => {}],
    ['缺优先依据', rows => rows.splice(rows.findIndex(row => row.id === 'evidence.priority'), 1)],
    ['已过期', rows => { rows.find(row => row.id === 'decision.priority').until = at; }],
    ['优先条件未知', rows => { rows.find(row => row.id === 'decision.priority').when = { signedOff: true }; }],
    ['只覆盖返回', rows => { issue(rows).precedence[0].slots = ['returns']; }],
  ]) {
    const rows = structuredClone(contrast);
    alter(rows);
    const { snapshot, task } = semanticKnowledge(rows);
    const review = production(task, highRisk);
    const caller = attempt(snapshot);
    const plan = caller.prepare();
    const winner = ruleById(plan, 'rule.issue/high');
    if (variant === '有效') {
      const outcome = review.results[0].result.detail;
      assert.deepEqual(outcome.outcomes.map(row => [row.id, row.slot]),
        ['request', 'returns', 'state'].map(slot => ['rule.issue/high', slot]), JSON.stringify(outcome));
      assert.deepEqual(review.deviations.map(row => row.slot).sort(), ['request', 'returns', 'state']);
      assert.equal(winner.applicability, '适用');
      assert.equal(ruleById(plan, 'rule.issue/reuse').applicability, '已被覆盖');
      const registration = caller.register();
      install(snapshot, registration, { fresh: false });
      const draft = render(registration, [resultStatement(winner.rule, ['request', 'returns', 'state'])]);
      assert.equal(caller.verify('artifact', registration, draft, '受控优先稿').check.usable, true);
    } else {
      assert.equal(review.results[0].result.state, 'partial', variant);
      assert.equal(winner.applicability, '待定', variant);
      if (variant === '只覆盖返回') {
        assert.deepEqual(review.results[0].result.detail.outcomes.map(row => row.slot), ['returns']);
      }
    }
  }
});

test('P2 return R2: a legacy observation is compared with the requirement in its own scope', () => {
  const rows = legacyEffect(legacyDecisions()).filter(row => row.id !== 'rule.handoff');
  const legacy = rows.find(row => row.id === 'rule.wait');
  legacy.approval.scope = rows.find(row => row.id === 'decision.wait').scope = legacy.claims[0].scope = '甲';
  const said = structuredClone(legacy);
  said.id = 'rule.legacy-actual';
  delete said.approval;
  said.claims[0].kind = 'implementation';
  said.claims[0].effect = { state: 'HOLD', returns: 'HOLD', sends: [] };
  const modern = structuredRules({ withPriority: false });
  issue(modern).claims = issue(modern).claims.filter(row => row.id === 'reuse');
  issue(modern).scope = issue(modern).claims[0].approval.scope = modern.find(row => row.id === 'decision.requirement').scope = '乙';
  const { task } = semanticKnowledge([...rows, said, ...modern]);
  const report = production(task, samePoint);
  assert.deepEqual(report.results[0].scopes, ['乙', '甲'].sort());
  assert.deepEqual(report.deviations.map(row => [row.scope, row.slot]).sort(), [['甲', 'returns'], ['甲', 'state']]);
});

test('P2 return R3: a user of two capabilities discovers both without attributing one to the other', () => {
  const capabilityA = 'capability.a';
  const capabilityB = 'capability.b';
  const user = 'scenario.two';
  const evidence = [registerProof.id];
  const rule = (id, applies_to, controls) => ({
    id, name: id, type: 'BusinessRule', applies_to, controls, evidence, stateless: '每次分别核实',
    claims: [{ id: 'one', kind: 'implementation', text: '对应办理规则 ' + id, effect: id, evidence }],
  });
  const { snapshot } = semanticKnowledge([
    { id: capabilityA, name: '设备借出', type: 'Capability', evidence },
    { id: capabilityB, name: '借出后的交接', type: 'Capability', evidence },
    { id: user, name: '联合办理', type: 'Scenario', links: [capabilityA, capabilityB]
      .map(to => ({ id: 'to-' + to, rel: 'uses', to, evidence })), evidence },
    rule('rule.a', capabilityA, capabilityA), rule('rule.b', capabilityB, capabilityB), rule('rule.two', user, application),
  ]);
  const references = object => table(query(low('page', snapshot, { object }))).clauses.map(row => row.ref.split('/')[1]).sort();
  assert.deepEqual(references(capabilityA), ['rule.a', 'rule.two']);
  assert.deepEqual(references(capabilityB), ['rule.b', 'rule.two']);
  const prepare = query({ v: 'kb.consume/1', target, task: '取件-任务', requestId: 'p2r3', op: 'prepare', snapshot,
    goal: '设备借出的联合办理', scope: [{ use: user, state: '包含', owner: '专业应用', reason: '使用两项能力' }],
    changes: [{ item: capabilityA, kind: '范围', from: '原入口', to: '联合入口', joins: [user] }] });
  for (const id of ['rule.a/one', 'rule.b/one', 'rule.two/one']) {
    const row = ruleById(prepare, id);
    assert.ok(row?.required && row.relevant.includes(user), id);
  }
});

test('P2 return R4: capability declarations from a P1 registration and draft read back unchanged', () => {
  const rows = legacyDecisions().filter(row => row.id !== 'rule.handoff');
  const waiting = rows.find(row => row.id === 'rule.wait');
  waiting.applies_to = capability;
  const original = waiting.claims[0];
  const { snapshot } = semanticKnowledge(rows);
  const caller = launchSuite(snapshot, windowId);
  caller.prepare();
  const legacy = { ...original, ref: snapshot + '/rule.wait/submit', applies_to: capability, controls: application,
    premises: [], unknown: [], evidence: original.evidence.map(id => snapshot + '/' + id), approval: waiting.approval,
    effective: { ...waiting.approval } };
  const registration = { ...caller.register(), rules: [legacy] };
  install(snapshot, registration, { fresh: false });
  const draft = render(registration, [statement(legacy)]);
  for (const response of [caller.verify('input', registration, draft, 'P1原输入'),
    caller.verify('artifact', registration, draft, 'P1原稿'), caller.receive(registration, draft, 'P1实收')]) {
    assert.equal(response.check.usable, true, JSON.stringify(response.check));
  }
  const fromCapability = read => table(query(low('page', read, { object: 'rule.wait' }))).clauses[0].applies_to;
  assert.equal(fromCapability(snapshot), capability);
  original.within = { use: windowId };
  assert.deepEqual(fromCapability(semanticKnowledge(rows).snapshot), [windowId]);
  delete original.within;
  for (const invalid of [[], [capability, '']]) {
    waiting.applies_to = invalid;
    assert.deepEqual(fromCapability(semanticKnowledge(rows).snapshot), []);
  }
});
