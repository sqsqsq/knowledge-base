import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { composeReading } from '../examples/enterprise-reading/serve.mjs';
import { exerciseAppointment } from './fixtures/v32/appointment.mjs';
import { enrollmentNames, enrollmentPoint, enrollmentQuestion, enrollmentRules, enrollmentSource, enrollmentTranscript,
  initialStates, receiptPoint } from './fixtures/v32/enrollment.mjs';
import { officeGoal, officeIntent, officePoint, officeQuestion } from './fixtures/v32/office.mjs';
import { publish } from './fixtures/v32/publication.mjs';
import { author, json, launch, manage, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';

const office = new URL('../examples/office/inputs/', import.meta.url);
const appointment = new URL('../examples/v32/office/reservation.md', import.meta.url);

function setupOffice(sandbox) {
  const source = sandbox.source('office', { 'handbook.md': new URL('handbook.md', office), 'memo.md': new URL('memo.md', office),
    'reservation.md': appointment });
  sandbox.init([source]);
  const { run } = sandbox;
  const start = run(['build', '--source', 'office', '--goal-file', '-'], officeGoal);
  assert.ok(start.task, JSON.stringify(start));
  const item = start.items.find(row => row.investigation?.path === 'handbook.md')?.item ?? start.next?.item;
  assert.ok(item, 'the scan must provide a work item for reading the document');
  const read = lines => run(['read', start.task, '--item', item, '--source', 'office', '--path', 'handbook.md', '--lines', lines]);
  const ways = read('3-3');
  const records = read('5-5');
  assert.match(ways.content, /窗口和自助柜/);
  assert.match(records.content, /电子交付记录/);
  assert.ok(ways.evidence && records.evidence);
  return { task: start.task, item, proofs: { ways: ways.evidence, records: records.evidence }, ...author(run, start.task) };
}

function assertSaved(reply, id) {
  assert.equal(reply.items?.find(row => row.id === id)?.status, 'saved', JSON.stringify({ result: reply.result,
    items: reply.items?.map(({ id, status, reason }) => ({ id, status, reason })), gaps: reply.gaps?.slice(0, 6) }));
}

function officialOffice(sandbox, question = officePoint.name) {
  return sandbox.run(['ask', '--request-file', '-'], { v: 1, op: 'context', target: sandbox.label,
    requestId: 'official', question });
}

function exerciseQualification(sandbox, { form, write, trial, task, item }) {
  const read = path => sandbox.run(['read', task, '--item', item, '--source', 'office', '--path', path, '--lines', '3-3']);
  const current = read('handbook.md');
  const memo = read('memo.md');
  const name = '自助领用资格检查';
  const existing = '窗口和自助柜均要在发放前核实领用人资格。';
  const proposal = '下月拟讨论取消自助领用的资格检查，当前未作决定。';
  assert.ok(current.evidence && current.content.includes(existing), JSON.stringify(current));
  assert.ok(memo.evidence && memo.content.includes(proposal), JSON.stringify(memo));
  const written = write(form('qualification-current-and-proposal', [
    ['qualification', 'object', { item, name, type: 'Capability', anchor: '核实领用人资格', basis: current.evidence }],
    ['current-check', 'claim', { item, target: '@qualification', kind: 'observation', text: existing, basis: current.evidence }],
    ['proposed-removal', 'claim', { item, target: '@qualification', kind: 'proposal', text: proposal, basis: memo.evidence }],
  ]));
  assertSaved(written, 'current-check');
  assertSaved(written, 'proposed-removal');
  const knowledge = written.changes.added.find(row => row.after.name === name)?.after;
  assert.ok(written.changes.excluded.some(row => row.subject === knowledge?.id && row.why.includes('提案')), JSON.stringify(written.changes.excluded));
  const asked = trial({ op: 'ask', requestId: 'current-qualification', questions: [{ id: 'qualification', question: name,
    role: '交付人员', purpose: 'explain' }] });
  const readback = asked.results[0].materials.find(row => row.record?.id === knowledge.id)?.record;
  assert.deepEqual(readback?.claims.map(row => [row.kind, row.text]), [['observation', existing]], JSON.stringify(readback));
  assert.ok(readback.claims[0].evidence.length);
  return { ref: knowledge.id, name, existing, revision: asked.revision };
}

function readUnstaged(trial, answer, field, value) {
  const [{ questionId, findings, gaps, status }] = answer.results;
  const rule = findings.find(row => row.rule?.effect?.[field] === value)?.rule;
  assert.equal(status, 'partial', JSON.stringify({ status, gaps }));
  assert.ok(rule?.ref, JSON.stringify({ status, gaps, field }));
  assert.equal(rule.stage, undefined);
  const focused = trial({ op: 'read', requestId: 'read-missing-stage', revision: answer.revision, questionId,
    query: { op: 'fetch', refs: [rule.ref], projection: 'clause' } }).results[0];
  assert.equal(focused.items[0]?.member.ref, rule.ref, JSON.stringify(focused));
  assert.equal(focused.coverage.state, 'limited');
  assert.match(JSON.stringify(focused.gaps), /阶段/);
  return { ask: gaps, read: focused.gaps };
}

async function exerciseBoundRead(sandbox, task) {
  let granted = true;
  const host = await manage(sandbox, {
    reader: () => granted ? { actor: 'candidate-reader', scope: 'delivery', disclose: () => true } : undefined,
    observer: () => ({ actor: 'original-observer', scope: 'handbook', disclose: at => at.path === 'handbook.md' }),
  });
  const selection = { task, session: 'receipt-practice', questions: [officeQuestion] };
  const reader = host.bindTryRead(selection);
  const questionId = officeQuestion.id;
  const first = await reader.run({ op: 'ask', requestId: 'question', questions: selection.questions });
  assert.equal(first.independence, 'host_bound');
  const ref = first.results[0].findings.find(finding => finding.rule?.effect?.交付记录 === '电子')?.rule.ref;
  assert.ok(ref, JSON.stringify(first));
  const lookup = { op: 'read', requestId: 'look-up', questionId, revision: first.revision,
    query: { op: 'fetch', refs: [ref], projection: 'clause' } };
  assert.equal((await reader.run(lookup)).results[0].items[0].member.ref, ref);
  const answer = { op: 'answer', requestId: 'save-answer', questionId, revision: first.revision,
    answer: '试验答复记录自助柜的交付记录方式。', refs: [ref], unresolved: [] };
  const receipt = (await reader.run(answer)).results[0];
  assert.equal(receipt.references, 'returned_for_question');
  assert.equal(receipt.delivery, 'unobserved');
  assert.ok(receipt.receipt);
  granted = false;
  assert.equal((await reader.run(lookup)).status, 'denied');
  assert.equal((await reader.run(answer)).status, 'denied');

  const where = { source: 'office', path: 'handbook.md', lines: '5-5' };
  const original = host.bindTrialObserver(selection, [where]);
  const witnessed = await original.read(questionId, where);
  assert.match(witnessed.content, /纸质签收条仅由窗口发放使用。自助柜生成电子交付记录。/);
  const seal = await original.retain(questionId, { requestId: 'observe-handbook', observation: witnessed.content, refs: [witnessed.ref] });
  assert.equal(seal.result, 'saved');
  assert.ok(seal.receipt);
  return { answer: receipt.receipt, original: seal.receipt };
}

async function exerciseEnrollment(products) {
  const sandbox = products.sandbox('enrollment');
  const code = sandbox.source('code', Object.fromEntries(['portal.mjs', 'registry.mjs', 'f2.mjs', 'probes.json'].map(name =>
    [name, new URL(name, enrollmentSource)])), 'git');
  const deployment = sandbox.source('deployment', { 'settings.json': new URL('partner/settings.json', enrollmentSource) }, 'git');
  const trace = join(sandbox.root, 'executed.txt');
  writeFileSync(trace, enrollmentTranscript());
  const execution = sandbox.source('execution', { 'executed.txt': trace });
  sandbox.init([code, deployment, execution]);
  const { run } = sandbox;
  const start = run(['build', '--source', 'code', '--source', 'deployment', '--source', 'execution', '--goal-file', '-'],
    '新增一种绑卡方式，请列现有用法、回归及限制。');
  const { task } = start;
  const item = start.next?.item;
  assert.ok(task && item, JSON.stringify(start));
  const read = (lines, independent = false) => run(['read', task, '--item', item, '--source', 'code',
    '--path', 'portal.mjs', '--lines', lines, ...(independent ? ['--independent'] : [])]);
  const direct = read('7-9');
  assert.match(direct.content, /return this\.request\('cards', 'bind'/);
  const initial = author(run, task);
  const { form, write, trial } = initial;
  const fix = (id, op, fields) => [id, op, { item, ...fields }];
  const bind = (id, name, type, anchor, basis) => fix(id, 'object', { name, type, anchor, basis });
  const use = (id, from, to, basis) => fix(id, 'link', { target: from, relation: 'uses', to, basis });
  const first = write(form('only-save', [
    bind('binding', enrollmentNames.binding, 'Capability', "'cards', 'bind'", direct.evidence),
    bind('save', enrollmentNames.save, 'Scenario', 'save(link)', direct.evidence),
    use('specific-use', '@save', '@binding', direct.evidence),
  ]));
  assertSaved(first, 'specific-use');
  const ask = requestId => trial({ op: 'ask', requestId, questions: [enrollmentQuestion] });
  const oldAnswer = ask('before-alias');
  const resolve = (reply, requestId) => trial({ op: 'read', requestId, revision: reply.revision, questionId: enrollmentQuestion.id,
    query: { op: 'resolve', names: [enrollmentNames.binding] } }).results[0].items[0];
  const inbound = (reply, requestId, root) => trial({ op: 'read', requestId, revision: reply.revision, questionId: enrollmentQuestion.id,
    query: { op: 'neighbors', roots: [root], relation: 'uses', direction: 'in' } }).results[0];
  const oldBinding = resolve(oldAnswer, 'resolve-before');
  const oldUses = inbound(oldAnswer, 'uses-before', oldBinding.id).items;
  assert.equal(oldUses.length, 1);

  const original = read('11-16', true);
  assert.match(original.content, /const send = this\.request/);
  assert.match(original.content, /linkId: saved\.id, caseId, channel/);
  assert.match(original.content, /this\.journal\.request\('pay', 'enroll'\)/);
  const traced = read('11-16');
  const accepted = first.items.find(row => row.id === 'binding').ref;
  const corrected = write(form('capture-open', [
    bind('open', enrollmentNames.open, 'Scenario', 'open(link, caseId, channel)', traced.evidence),
    use('downstream-use', '@open', accepted, traced.evidence),
    fix('pass-binding', 'claim', { target: '@open', kind: 'implementation', scope: '门户当前调用', basis: traced.evidence,
      text: '开通入口把保存后的绑定号传为 linkId，申请号 caseId 单独传入。' }),
  ]));
  assertSaved(corrected, 'downstream-use');
  const newAnswer = ask('after-alias');
  assert.notEqual(newAnswer.revision, oldAnswer.revision);
  const newBinding = resolve(newAnswer, 'resolve-after');
  const found = inbound(newAnswer, 'uses-after', newBinding.id);
  assert.equal(found.items.length, 2, JSON.stringify(found));
  assert.ok(found.items.some(row => row.from === oldUses[0].from));

  const readProof = (source, path, lines) => {
    const received = run(['read', task, '--item', item, '--source', source, '--path', path, '--lines', lines]);
    assert.ok(received.evidence && received.content, JSON.stringify(received));
    return received.evidence;
  };
  const executionProof = (first, last = first) => readProof('execution', 'executed.txt', `${first}-${last}`);
  const size = initialStates.length;
  const evidence = {
    application: readProof('code', 'registry.mjs', '7-15'), receipts: readProof('code', 'registry.mjs', '29-34'),
    transcript: executionProof(1, 4 * size), local: executionProof(1, size), forwarded: executionProof(size + 1, 2 * size),
    decision: [2 * size, 3 * size].map(start => ({ pending: executionProof(start + 2), late: executionProof(start + 1, start + size) })),
  };
  const openRef = corrected.items.find(row => row.id === 'open')?.ref;
  const saved = write(form('enrollment-rules', enrollmentRules(item, openRef, evidence)));
  for (const id of ['local', 'forwarded', 'approve-pending', 'reject-pending', 'approve-late', 'reject-late']) assertSaved(saved, id);
  assert.match(JSON.stringify(saved.gaps), /阶段.*依据/);
  const forwarded = saved.items.find(row => row.id === 'forwarded');
  const trialQuestion = { id: 'routes', question: '开通申请如何处理，回执怎样改变开通申请？', role: '回归测试', purpose: 'explain',
    inputs: { 渠道: 'gray', state: 'NONE', 决定: 'approve' } };
  const incomplete = trial({ op: 'ask', requestId: 'route-without-stage', questions: [trialQuestion] });
  const missingStage = readUnstaged(trial, incomplete, '转交', 'partner');
  const sameReturn = write(form('wrong-same-return', [['wrong', 'replace', { item, target: forwarded.ref,
    effect: ['返回 = PENDING', '申请状态 = PENDING', '追加请求 = grant.requested.v1'], basis: evidence.forwarded }]], { mode: 'preview' }));
  assert.equal(sameReturn.items?.[0]?.status, 'contradiction', JSON.stringify(sameReturn.items));
  assert.equal(sameReturn.revision, saved.revision);
  const stageRepair = write(form('enrollment-stage', [['stage', 'replace', { item, target: forwarded.ref,
    stage: enrollmentPoint.stage, 'stage-basis': evidence.forwarded, basis: [evidence.forwarded, evidence.application] }]]));
  assertSaved(stageRepair, 'stage');
  const stageRestored = trial({ op: 'ask', requestId: 'route-with-stage', questions: [trialQuestion] });
  assert.notEqual(stageRestored.revision, incomplete.revision);
  assert.doesNotMatch(JSON.stringify(stageRestored.results[0].gaps), /阶段/);
  assert.equal(hit(stageRestored.results[0], enrollmentPoint.event)?.slots.转交, 'partner');

  const formal = await mergePatch(sandbox, task, run(['prepare', task]));
  const view = await publish(sandbox, formal, 'enrollment-reader');
  const exchange = join(sandbox.root, 'exchange');
  mkdirSync(exchange);
  const config = view.deliver(exchange);
  const { api, v2 } = await composeReading(join(products.access, 'kit'), join(exchange, config));
  const target = 'test-enrollment-reader';
  const resolved = v2({ providerV: 2, requestId: 'formal-resolve', target: 'test-enrollment-reader', op: 'resolve',
    snapshot: view.snapshot, names: [...Object.values(enrollmentNames), enrollmentPoint.name] });
  assert.equal(resolved.coverage.state, 'complete');
  const id = name => resolved.items.find(row => row.name === name)?.id;
  const reading = v2({ providerV: 2, requestId: 'formal-uses', target: 'test-enrollment-reader', op: 'neighbors', snapshot: view.snapshot,
    roots: [id(enrollmentNames.binding)], relation: 'uses', direction: 'in' });
  assert.equal(reading.coverage.state, 'complete');
  assert.deepEqual(new Set(reading.items.map(row => row.from)), new Set([id(enrollmentNames.save), id(enrollmentNames.open)]));
  const open = id(enrollmentNames.open);
  const save = id(enrollmentNames.save);
  const binding = id(enrollmentNames.binding);
  const app = id(enrollmentPoint.name);
  for (const [point, count] of [[enrollmentPoint, 2], [receiptPoint, 4]]) {
    const query = { providerV: 2, requestId: point.stage, target, op: 'rulesFor', snapshot: view.snapshot,
      controls: app, event: point.event, stage: point.stage, uses: [open] };
    const rules = v2(query);
    assert.equal(rules.coverage.state, 'complete', JSON.stringify(rules));
    assert.equal(rules.items.length, count, JSON.stringify(rules));
    assert.ok(rules.items.every(row => row.rule.evidence.length && row.rule.stage === point.stage));
    const saveCandidates = v2({ ...query, requestId: `${point.stage}-save`, uses: [save] }).items;
    assert.ok(saveCandidates.every(row => row.rule.use?.includes(open) && !row.rule.use.includes(save)));
  }
  const outcomes = checkEnrollmentConsumption(api, v2, target, { open, save, binding }, view.snapshot);
  return { candidate: [oldAnswer.revision, newAnswer.revision, incomplete.revision, stageRestored.revision],
    K: formal, M: view.snapshot, missingStage, outcomes };
}

function hit(response, event) {
  const hits = response.findings.flatMap(row => row.judgment?.findings ?? [])
    .filter(row => row.rule.event === event && row.state === 'hit');
  assert.ok(hits.length <= 1, JSON.stringify(hits));
  return hits[0];
}

function checkEnrollmentConsumption(api, v2, target, ids, snapshot) {
  const changes = [{ kind: '入口', item: ids.binding, from: '现有入口', to: '新增绑卡入口' }];
  const legacy = () => { throw new Error('The suite can only use the actual M reader'); };
  let scope;
  legacy.binding = (to, task) => to === target && task === 'enrollment-regression' ? { task, scope, changes,
    readerScope: 'enrollment-reader', at: '2026-12-05' } : undefined;
  const consume = api.assemble(legacy, v2);
  function select(requestId, use, values) {
    scope = [ids.open, ids.save].map(id => ({ use: id, uses: [ids.binding], owner: '回归负责人',
      state: id === use ? '包含' : '不包含', reason: '本次回归选择' }));
    const response = consume({ v: 'kb.consume/2', requestId, task: 'enrollment-regression', op: 'prepare', target,
      snapshot, goal: '新增绑卡方式后的开通申请影响', changes, scope, values, eventAt: '2026-12-05' });
    assert.equal(response.snapshot, snapshot, JSON.stringify(response));
    assert.equal(response.registration.scope.find(row => row.use === use)?.state, '包含');
    return response;
  }
  const values = { 渠道: 'ordinary', state: 'NONE', 决定: 'approve' };
  const local = hit(select('local', ids.open, values), enrollmentPoint.event)?.slots;
  const remote = hit(select('forwarded', ids.open, { ...values, 渠道: 'gray' }), enrollmentPoint.event)?.slots;
  assert.deepEqual({ ...local }, { returns: 'PENDING', state: { set: 'PENDING' }, sends: ['grant.requested.v1'] });
  assert.deepEqual({ ...remote }, { returns: 'PENDING', 转交: 'partner' });
  assert.equal(hit(select('only-save', ids.save, values), enrollmentPoint.event), undefined);
  const accepted = hit(select('reply-pending', ids.open, { ...values, state: 'PENDING' }), receiptPoint.event)?.slots;
  const rejected = hit(select('reject-pending', ids.open, { ...values, 决定: 'reject', state: 'PENDING' }), receiptPoint.event)?.slots;
  const late = hit(select('late-reply', ids.open, { ...values, state: 'REJECTED' }), receiptPoint.event)?.slots;
  assert.deepEqual({ ...accepted }, { returns: 'HANDLED', state: { set: 'OPEN' } });
  assert.deepEqual({ ...rejected }, { returns: 'HANDLED', state: { set: 'REJECTED' } });
  assert.deepEqual({ ...late }, { returns: 'IGNORED' });
  return { local, remote, accepted, rejected, late };
}

test('v3.2 Windows products preserve an evidenced rule stage through K, M and natural receipt', async t => {
  const products = unpackProducts(t);
  const positive = products.sandbox('with-stage');
  const writerBuild = json(join(positive.w, 'kit', 'version.json'));
  const readerBuild = json(join(products.access, 'release.json'));
  assert.equal(writerBuild.version, readerBuild.version);
  assert.equal(writerBuild.source.fingerprint, readerBuild.source.fingerprint);
  assert.ok(writerBuild.commands.includes('write') && writerBuild.commands.includes('try-read'), JSON.stringify(writerBuild));
  assert.equal(readerBuild.commands, undefined);
  const emptyAccess = launch(products.base, join(products.access, 'kb-access.cmd'), [], JSON.stringify({
    v: 1, requestId: 'probe-access', op: 'list', target: 'unregistered',
  }));
  assert.equal(emptyAccess.code, 3);
  assert.equal(emptyAccess.body.status, 'denied');

  await t.test('binding relation correction survives formal readback', async subtest => {
    const result = await exerciseEnrollment(products);
    subtest.diagnostic(JSON.stringify(result));
    assert.match(JSON.stringify(result.missingStage.ask), /阶段/);
  });
  await t.test('office candidate decisions and natural receipt', subtest => exerciseOffice(subtest, products, positive, writerBuild));
});

async function exerciseOffice(t, products, positive, writerBuild) {
  const selected = setupOffice(positive);
  const { form, write, trial, review, task, item, proofs } = selected;
  const intents = options => officeIntent(proofs, options)
    .map(([id, op, fields]) => [id, op, { item, ...fields }]);
  const emptyK = positive.git('rev-parse', 'HEAD');
  const blank = officialOffice(positive);
  assert.equal(blank.status, 'no_match');
  assert.deepEqual(blank.items, []);
  const writeRevision = review().writeRevision;
  const withoutInventory = write(form('missing-inventory', intents({ inventory: false, window: false }), { at: writeRevision }));
  assert.equal(withoutInventory.items?.find(row => row.id === 'cabinet')?.status, 'needs_evidence', JSON.stringify(withoutInventory));
  assert.equal(withoutInventory.items?.find(row => row.id === 'handover')?.status, 'blocked', JSON.stringify(withoutInventory));
  assert.equal(review().writeRevision, writeRevision);

  const incomplete = write(form('only-cabinet', intents({ window: false })));
  assertSaved(incomplete, 'cabinet');
  assert.match(JSON.stringify(incomplete.gaps ?? review().gaps), /窗口/);
  const first = trial({ op: 'ask', requestId: 'initial-delivery', questions: [officeQuestion] });
  assert.ok(first.revision, JSON.stringify(first));
  assert.ok(first.results.some(row => row.questionId === officeQuestion.id));
  assert.deepEqual(officialOffice(positive), blank);
  assert.equal(positive.git('rev-parse', 'HEAD'), emptyK);

  // The second write explicitly references the accepted inventory and objects. It only fills the missing cell.
  const accepted = id => incomplete.items.find(row => row.id === id)?.ref;
  const [, , counter] = intents().find(([id]) => id === 'counter');
  const update = form('add-counter', [['counter', 'rule', { ...counter, target: accepted('handover'), use: accepted('scenario'),
    exit: accepted('counter-exit') }]]);
  const complete = write(update);
  assertSaved(complete, 'counter');
  const replay = write(update);
  assert.equal(replay.revision, complete.revision);
  assert.deepEqual(replay.items, complete.items);
  const reused = trial({ op: 'ask', requestId: 'old-delivery', revision: first.revision, questions: [officeQuestion] }, 4);
  assert.equal(reused.status, 'version_mismatch');
  const second = trial({ op: 'ask', requestId: 'revised-delivery', questions: [officeQuestion] });
  assert.notEqual(second.revision, first.revision);
  assert.match(JSON.stringify(second.results), /交付记录/);
  assert.deepEqual(officialOffice(positive), blank);
  const witnessed = await exerciseBoundRead(positive, task);
  const qualification = exerciseQualification(positive, selected);
  const beforeQualification = officialOffice(positive, qualification.name);
  assert.equal(beforeQualification.status, 'no_match');
  assert.deepEqual(beforeQualification.items, []);
  const appointment = exerciseAppointment(positive);

  const negative = products.sandbox('without-stage');
  const control = setupOffice(negative);
  const noStage = control.write(control.form('without-stage', officeIntent(control.proofs, { stage: false })
    .map(([id, op, fields]) => [id, op, { item: control.item, ...fields }])));
  assertSaved(noStage, 'cabinet');
  assert.match(JSON.stringify(noStage.gaps), /阶段.*依据/);
  const partial = control.trial({ op: 'ask', requestId: 'missing-stage-trial', questions: [officeQuestion] });
  const missingStage = readUnstaged(control.trial, partial, '交付记录', '电子');

  const positiveK = await mergePatch(positive, task, positive.run(['prepare', task]));
  const official = officialOffice(positive);
  assert.equal(official.status, 'ok', JSON.stringify(official));
  assert.equal(official.snapshot, positiveK);
  assert.ok(official.items.some(row => row.content.includes('自助柜记录交付。')), JSON.stringify(official.items));
  const officialQualification = officialOffice(positive, qualification.name);
  assert.equal(officialQualification.status, 'ok', JSON.stringify(officialQualification));
  assert.equal(officialQualification.snapshot, positiveK);
  const qualificationPage = officialQualification.items.find(row => row.object === qualification.ref);
  assert.ok(qualificationPage?.content.includes(qualification.existing), JSON.stringify(officialQualification));
  assert.ok(!officialQualification.items.some(row => row.content.includes('取消自助领用的资格检查')), JSON.stringify(officialQualification));
  const negativeK = await mergePatch(negative, control.task, negative.run(['prepare', control.task]));
  const design = await publish(positive, positiveK, 'design');
  const receipt = await publish(positive, positiveK, 'receiver');
  const limited = await publish(negative, negativeK, 'receiver-no-stage');
  assert.notEqual(design.snapshot, receipt.snapshot);
  const exchange = join(products.base, 'exchange');
  mkdirSync(exchange);
  const files = [design, receipt, limited].map(view => view.deliver(exchange));
  for (const { w, k, root } of [positive, negative]) {
    for (const path of [w, k, join(root, 'office')]) renameSync(path, path + '-detached');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:path|kb_git_exe)$/i.test(key)));
  env.PATH = join(process.env.SystemRoot, 'System32');
  const worker = fileURLToPath(new URL('./fixtures/v32/receive-office.mjs', import.meta.url));
  const processResult = spawnSync(process.execPath, ['--no-experimental-sqlite', worker, products.access, exchange, ...files], {
    cwd: exchange, env, encoding: 'utf8', input: JSON.stringify({ positiveK, negativeK }), timeout: 30_000,
  });
  assert.ifError(processResult.error);
  assert.equal(processResult.status, 0, processResult.stderr + processResult.stdout);
  const result = JSON.parse(processResult.stdout);
  t.diagnostic(JSON.stringify({ version: writerBuild.version, source: writerBuild.source.fingerprint,
    candidate: [first.revision, second.revision], K: [positiveK, negativeK], M: [design.snapshot, receipt.snapshot, limited.snapshot],
    witnessed, appointment, qualification: { revision: qualification.revision, before: beforeQualification.status,
      after: officialQualification.status, snapshot: officialQualification.snapshot }, missingStage, result }));
  assert.match(JSON.stringify(missingStage.ask), /阶段/);
}
