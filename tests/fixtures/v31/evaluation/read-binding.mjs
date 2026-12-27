import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeReading } from '../../../../examples/enterprise-reading/serve.mjs';
import { checksum, openSuite } from '../../../../examples/suite/host.mjs';
import { bindingAcceptance } from './cases.mjs';

const [access, exchange, home] = process.argv.slice(2);
const { ids, ruleId, approved, proof, designer, recipient } = JSON.parse(readFileSync(0, 'utf8'));
const { goal, names, point, when, date, approvalWindow, effect, priorStates } = bindingAcceptance;
mkdirSync(home);
const designHome = join(home, 'design');
const recipientHome = join(home, 'recipient');
for (const path of [designHome, recipientHome]) mkdirSync(path);
const json = (path, value) => writeFileSync(path, JSON.stringify(value));
const designPath = join(exchange, 'designers.json');
const recipientPath = join(exchange, 'receivers.json');
const readers = await Promise.all([designPath, recipientPath].map(path =>
  composeReading(join(access, 'kit'), path)));
const [design, reception] = readers;
const ref = approved + '/' + ruleId;
const outcome = { ...effect, state: { set: effect.state } };
for (const [index, reader] of readers.entries()) {
  const { target, current: snapshot } = reader.config().reader;
  assert.equal(snapshot, [designer, recipient][index]);
  const request = (op, fields) => reader.v2({ providerV: 2, requestId: op, target, op, snapshot, ...fields });
  const relation = request('neighbors', { roots: [ids.bind], relation: 'uses', direction: 'in' });
  assert.equal(relation.coverage.state, 'complete');
  assert.deepEqual(new Set(relation.items.map(row => row.from)), new Set([ids.save, ids.open]));
  const clause = request('fetch', { refs: [ref], projection: 'clause' });
  assert.equal(clause.items.length, 1, JSON.stringify(clause));
  assert.deepEqual(clause.items[0].clause.effect, outcome);
  assert.deepEqual(clause.items[0].clause.when, when);
  assert.equal(request('fetch', { refs: [ref], projection: 'clause', snapshot: [recipient, designer][index] }).status, 'version_mismatch');
}

const changes = [{ kind: '入口', item: names.bind, from: '原入口', to: '新入口' }];
const basePolicy = { goal, at: date, eventAt: date, canAsk: true,
  allowed: ['prepare', 'draft', 'submit', 'deliver', 'receive'], changes, values: { ...when, state: 'NONE' } };
const target = design.config().reader.target;
const recipientTarget = reception.config().reader.target;
const task = 'binding-change';
let policy = { ...basePolicy, target, reader: 'designer', author: 'fixture-author',
  handoffHistory: ['input', 'artifact', 'delivery'] };
let receivePolicy = { ...basePolicy, target: recipientTarget, reader: 'software-recipient', author: 'fixture-recipient' };
const open = () => openSuite({ installation: access, workspace: designHome, authorize: () => policy, provider: design.v2 });
const host = await open();
const receiver = await openSuite({ installation: access, workspace: recipientHome,
  authorize: () => receivePolicy, provider: reception.v2 });

async function chooseUse(suite, task, directory, snapshot, grant) {
  const initial = suite.prepare(task);
  assert.equal(initial.snapshot, snapshot);
  assert.deepEqual(new Set(initial.registration.scope.map(row => row.use)), new Set([ids.open, ids.save]));
  const questions = initial.investigation.next.filter(row => row.kind === 'question');
  assert.equal(questions.length, 1, JSON.stringify({ next: initial.investigation.next, gaps: initial.gaps }));
  const [question] = questions;
  const display = await suite.display(task, text => {
    assert.match(text, /用途/);
    writeFileSync(join(directory, 'shown.txt'), text);
    return 'shown.txt';
  });
  const counted = (response, kind) => response.investigation.receipts.filter(row => row.kind === kind && row.state === 'accepted').length;
  const choice = initial.registration.scope.map(row => ({ ...row, state: row.use === ids.open ? '包含' : '不包含',
    reason: '本任务负责人选择随后开通', decision: task + '/' + row.use }));
  const decisions = choice.map(row => ({ id: row.decision, item: row.use, scope: row.use,
    choice: row.state, authority: '合成套件负责人', kind: 'approved', from: approvalWindow.from }));
  grant({ scope: choice, decisions, selection: { ...question.step, action: question.id, kind: 'choice', value: '随后开通' } });
  const selected = suite.prepare(task);
  grant({ scope: choice, decisions, selection: undefined });
  assert.equal(selected.registration.scope.find(row => row.use === ids.save).state, '不包含');
  assert.equal(selected.registration.scope.find(row => row.use === ids.open).state, '包含');
  assert.equal(counted(display, 'displayed'), 1);
  assert.equal(counted(selected, 'choice'), 1);
  return { registration: selected.registration, shown: counted(display, 'displayed'), acceptedChoices: counted(selected, 'choice') };
}

const designChoice = await chooseUse(host, task, designHome, designer, next => { policy = { ...policy, ...next }; });
assert.ok(designChoice.registration.rules.some(row => row.ref === ref));
const statement = { id: 'local-enrollment', ref, where: '设计/随后开通', use: ids.open,
  purpose: 'requirement', conditions: { all: [when, { event: 'open', ...point, state: priorStates, use: [ids.open] }] },
  disposition: 'use', reason: '合成作者逐项采用同一批准条款',
  results: Object.entries(outcome).map(([slot, value]) => ({ slot, value, basis: [ref] })) };
const content = ({ knowledge, scope, changes, items }, row) => ({ knowledge, scope, changes, items, statements: [row] });
const save = (name, row) => { json(join(designHome, name), content(designChoice.registration, row)); return name; };
const returnOnly = { ...statement, results: statement.results.filter(row => row.slot !== 'sends') };
const missingInput = await host.draft(task, save('missing-input.json', returnOnly), () => assert.fail('missing input reached author'));
assert.equal(missingInput.status, 'draft_only');
assert.ok(missingInput.input.check.lost.some(row => row.where.endsWith('/sends')));
const drafted = await host.draft(task, save('input.json', statement), actual => {
  assert.deepEqual(JSON.parse(actual), content(designChoice.registration, statement));
  return save('draft.json', statement);
});
assert.equal(drafted.status, 'drafted', JSON.stringify(drafted.input?.check));
const replaced = host.submit(task, save('excluded-in-draft.json', { ...statement, disposition: 'exclude' }));
assert.equal(replaced.check.usable, false);
assert.ok(replaced.check.switched.length);
const pending = host.submit(task, save('pending-in-draft.json', { ...statement, disposition: 'pending' }));
assert.equal(pending.check.usable, false);
const missingDraft = host.deliver(task, save('missing-draft.json', returnOnly), 'blocked.json');
assert.equal(missingDraft.status, 'draft_only');
assert.ok(missingDraft.check.check.lost.some(row => row.where.endsWith('/sends')));
assert.equal(host.submit(task, drafted.draft).check.usable, true);
const delivered = host.deliver(task, drafted.draft, 'delivered.json');
assert.equal(delivered.status, 'delivered');
const deliveredBytes = readFileSync(join(designHome, delivered.location));

// Role changes within the design audience preserve the original target and its authorized M.
policy = { ...policy, reader: 'design-audience-recipient' };
const sameView = await open();
const missingReceipt = sameView.receive(task, save('missing-receipt.json', returnOnly));
assert.equal(missingReceipt.check.usable, false);
assert.ok(missingReceipt.check.lost.some(row => row.where.endsWith('/sends')));
const handoff = missingReceipt.check.handoff;
assert.deepEqual(handoff.stages.map(row => [row.stage, row.state]),
  [['input', 'verified'], ['artifact', 'verified'], ['delivery', 'verified'], ['receive', 'difference']]);
assert.equal(handoff.stages[2].receipt.digest, checksum(deliveredBytes));
assert.ok(handoff.firstDifferences.some(row => row.stage === 'receive' && row.where.endsWith('/sends') && !row.recovered));
const received = sameView.receive(task, delivered.location);
assert.equal(received.check.usable, true, JSON.stringify(received.check));
assert.equal(received.check.observed.digest, checksum(deliveredBytes));
assert.deepEqual(received.check.handoff.stages.map(row => [row.stage, row.state]),
  handoff.stages.map(row => [row.stage, 'verified']));
const changed = await openSuite({ installation: access, workspace: designHome, authorize: () => ({ ...policy,
  values: { ...policy.values, grayPartner: 'on' } }), provider: design.v2 });
const changedPremise = changed.receive(task, delivered.location);
assert.equal(changedPremise.check.usable, false);
assert.ok(changedPremise.check.purposes.every(row => row.state !== 'supported'));

// Transfer unchanged bytes into a separate task store. The recipient never receives access to the design binding.
const transferred = 'incoming-design.json';
copyFileSync(join(designHome, delivered.location), join(recipientHome, transferred));
const incoming = readFileSync(join(recipientHome, transferred));
assert.deepEqual(incoming, deliveredBytes);
const originalRead = reception.v2({ providerV: 2, requestId: 'recipient-original', target: recipientTarget,
  op: 'open', requestedSnapshot: designer, purpose: 'impact' });
assert.equal(originalRead.status, 'version_mismatch');
assert.equal(originalRead.items.length, 0);
const foreignTarget = reception.v2({ providerV: 2, requestId: 'recipient-foreign-target', target,
  op: 'open', requestedSnapshot: designer, purpose: 'impact' });
assert.equal(foreignTarget.status, 'denied');
assert.equal(foreignTarget.items.length, 0);
const recipientTask = 'recipient-reassessment';
const originalArtifact = receiver.receive(recipientTask, transferred);
assert.equal(originalArtifact.status, 'version_mismatch');
assert.equal(originalArtifact.check?.usable, undefined);

const recipientChoice = await chooseUse(receiver, recipientTask, recipientHome, recipient,
  next => { receivePolicy = { ...receivePolicy, ...next }; });
const { registration: own } = recipientChoice;
const ownRule = own.rules.find(row => row.ref === ref);
assert.ok(ownRule, 'The recipient must independently retrieve the current clause');
const transportedClaim = JSON.parse(incoming).statements[0];
const reassessment = 'recipient-assessment.json';
json(join(recipientHome, reassessment), content(own, { ...transportedClaim, ref: ownRule.ref, where: '接收复核/随后开通',
  results: transportedClaim.results.map(row => ({ ...row, basis: [ownRule.ref] })) }));
const reassessed = receiver.receive(recipientTask, reassessment);
assert.equal(reassessed.snapshot, recipient);
assert.equal(reassessed.check.usable, true, JSON.stringify(reassessed.check));
assert.equal(reassessed.check.observed.digest, checksum(readFileSync(join(recipientHome, reassessment))));
assert.deepEqual(new Set(reassessed.check.purposes.filter(row => row.state === 'supported').map(row => row.slot)),
  new Set(Object.keys(outcome)));

const originalDesignBinding = readFileSync(designPath);
const provision = reception.config();
json(recipientPath, { ...provision, reader: { ...provision.reader, withdrawn: [proof] } });
const restricted = receiver.receive(recipientTask, reassessment);
assert.equal(restricted.snapshot, recipient);
assert.equal(restricted.check.usable, false);
assert.ok(!restricted.check.reopen.some(row => row.why.includes('退出当前已核集合')));
const proofAfterCut = reception.v2({ providerV: 2, requestId: 'recipient-current-proof', target: recipientTarget,
  op: 'fetch', snapshot: recipient, refs: [proof], projection: 'evidence' });
assert.equal(proofAfterCut.coverage.restricted, true);
assert.deepEqual(proofAfterCut.items, []);
const designedDuringCut = sameView.receive(task, delivered.location);
assert.equal(designedDuringCut.snapshot, designer);
assert.equal(designedDuringCut.check.usable, true);
assert.deepEqual(readFileSync(designPath), originalDesignBinding);

const observed = result => ({ snapshot: result.snapshot, status: result.status, usable: result.check?.usable,
  actual: result.check?.observed, supported: result.check?.purposes.filter(row => row.state === 'supported')
    .map(({ slot, ref, use }) => ({ slot, ref, use })) });
console.log(JSON.stringify({
  scope: { design: { shown: designChoice.shown, acceptedChoices: designChoice.acceptedChoices },
    recipient: { shown: recipientChoice.shown, acceptedChoices: recipientChoice.acceptedChoices } },
  sameView: { received: observed(received), firstDifferences: handoff.firstDifferences,
    observedOmissions: [missingInput.input, missingDraft.check, missingReceipt].map(observed),
    changedPremise: observed(changedPremise) },
  crossAudience: { transportedDigest: checksum(incoming), oldSnapshotStatus: originalRead.status,
    foreignTargetStatus: foreignTarget.status, originalArtifactStatus: originalArtifact.status,
    reassessed: observed(reassessed), restricted: observed(restricted),
    proofAfterCut: { status: proofAfterCut.status, restricted: proofAfterCut.coverage.restricted,
      visible: proofAfterCut.items.length }, designDuringCut: observed(designedDuringCut) },
}));
