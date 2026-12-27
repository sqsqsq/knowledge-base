import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Portal } from '../v31/raw/portal.mjs';
import { connect } from '../v31/raw/f2.mjs';
import { register } from '../v31/raw/registry.mjs';

export const enrollmentSource = new URL('../v31/raw/', import.meta.url);
export const enrollmentQuestion = { id: 'uses', question: '绑卡在什么入口被使用？新增一种绑卡方式会影响哪些用途？',
  role: '回归测试', purpose: 'explain' };
export const enrollmentNames = { binding: '绑卡', save: '仅保存绑定', open: '随后开通' };
export const enrollmentPoint = { name: '开通申请', event: '开通申请', stage: 'enroll' };
export const receiptPoint = { event: '处理授权回执', stage: 'grant.decided.v1' };
export const channels = ['ordinary', 'gray'];
export const initialStates = ['NONE', 'PENDING', 'OPEN', 'REJECTED'];
const decisions = ['approve', 'reject'];
const caseId = 'separate-case';

// This runs the original public fixture. It never receives K, candidate output, or a test expectation.
export function replayEnrollment(channel, options = {}) {
  const settings = JSON.parse(readFileSync(new URL('partner/settings.json', enrollmentSource), 'utf8'));
  const cases = options.initial && options.initial !== 'NONE' ? { [caseId]: options.initial } : {};
  const initialState = cases[caseId] ?? 'NONE';
  const state = { bindings: {}, reusable: options.reusable ? ['linked-card'] : [], cases, outbox: [], forwarded: [] };
  const registry = register(state, settings.extra);
  const calls = [];
  const request = connect({ find(key) { calls.push(key); return registry.find(key); } }, settings);
  const log = [];
  const portal = new Portal(request, { request: (...args) => log.push(args) });
  const result = options.saveOnly ? portal.save('linked-card') : options.unbound
    ? request('pay', 'enroll', { linkId: 'missing', caseId, channel })
    : portal.open('linked-card', caseId, channel);
  return { initialState, result, cases: state.cases, outbox: state.outbox, forwarded: state.forwarded, log, calls };
}

export function replayDecision(initialState, decision) {
  const state = { cases: initialState === 'NONE' ? {} : { [caseId]: initialState }, bindings: {}, reusable: [],
    outbox: [], forwarded: [] };
  const registry = register(state);
  const received = { type: 'grant.decided.v1', caseId, decision };
  const result = registry.receive(received);
  return { 决定: decision, initialState, received, result, cases: state.cases, outbox: state.outbox };
}

// Each row records the inputs and observable result of a fresh invocation under the fixed settings.
export function enrollmentTranscript() {
  const open = channels.flatMap(channel => initialStates.map(initial => {
    const witnessed = replayEnrollment(channel, { initial });
    return JSON.stringify({ 渠道: channel, ...witnessed,
      转交: witnessed.forwarded.length ? witnessed.calls.at(-1)[0] : '' });
  }));
  const receipts = decisions.flatMap(decision => initialStates.map(initial => JSON.stringify(replayDecision(initial, decision))));
  return [...open, ...receipts].join('\n') + '\n';
}

export function enrollmentRules(item, use, proof) {
  const scope = '固定转交配置、绑定有效且不可复用的开通';
  const { event, name } = enrollmentPoint;
  const target = '@application';
  const intent = (id, op, fields) => [id, op, { item, scope, ...fields }];
  const inventory = (id, entry, fields) => intent(id, 'inventory', { target, entry, ...fields });
  const branch = (id, when, basis, effect, options = {}) => {
    const point = options.point ?? enrollmentPoint;
    const state = (options.states ?? initialStates).join(', ');
    return [inventory(`${id}-exit`, 'exit', { event: point.event, state, when, effect, basis }),
      intent(id, 'rule', { name: point.event, target, use, kind: 'implementation', event: point.event, exit: `@${id}-exit`,
        state, stage: point.stage,
        ...(options.missingStage ? {} : { 'stage-basis': basis }), when, effect,
        basis: [basis, options.anchor ?? proof.application] })];
  };
  return [intent('application', 'object', { name, type: 'BusinessObject', anchor: 'caseId', basis: proof.application }),
    inventory('channels', 'action', { event, axis: `渠道 = ${channels.join(', ')}`, basis: proof.transcript }),
    inventory('states', 'state', { values: initialStates.join(', '), basis: proof.transcript }),
    inventory('request-message', 'message', { name: 'grant.requested', version: 'v1', basis: proof.local }),
    ...branch('local', '渠道 = ordinary', proof.local, ['返回 = PENDING', '申请状态 = PENDING', '追加请求 = grant.requested.v1']),
    ...branch('forwarded', '渠道 = gray', proof.forwarded, ['返回 = PENDING', '转交 = partner'], { missingStage: true }),
    inventory('decisions', 'action', { event: receiptPoint.event, axis: `决定 = ${decisions.join(', ')}`, basis: proof.transcript }),
    ...decisions.flatMap((decision, index) => {
      const when = `决定 = ${decision}`;
      const options = { point: receiptPoint, anchor: proof.receipts };
      return [
        ...branch(`${decision}-pending`, when, proof.decision[index].pending,
          ['返回 = HANDLED', `申请状态 = ${decision === 'approve' ? 'OPEN' : 'REJECTED'}`], { ...options, states: ['PENDING'] }),
        ...branch(`${decision}-late`, when, proof.decision[index].late,
          ['返回 = IGNORED'], { ...options, states: initialStates.filter(state => state !== 'PENDING') }),
      ];
    })];
}

export function checkEnrollmentWitnesses() {
  const local = replayEnrollment('ordinary');
  const redirected = replayEnrollment('gray');
  assert.equal(local.result, 'PENDING');
  assert.equal(redirected.result, local.result);
  assert.deepEqual(local.calls.at(-1), ['pay', 'enroll']);
  assert.deepEqual(redirected.calls.at(-1), ['partner', 'enroll']);
  assert.deepEqual(local.cases, { 'separate-case': 'PENDING' });
  assert.deepEqual(local.outbox, [{ type: 'grant.requested.v1', linkId: 'linked-card', caseId: 'separate-case' }]);
  assert.deepEqual(local.forwarded, []);
  assert.deepEqual(redirected.cases, {});
  assert.deepEqual(redirected.outbox, []);
  assert.deepEqual(redirected.forwarded, [{ linkId: 'linked-card', caseId: 'separate-case' }]);
  assert.deepEqual(local.log, redirected.log, 'a similarly named logger cannot distinguish the actual action');
  for (const channel of channels) {
    const pending = replayEnrollment(channel, { initial: 'PENDING' });
    assert.equal(pending.initialState, 'PENDING');
    assert.equal(pending.result, local.result);
    assert.deepEqual(pending.outbox, channel === 'ordinary' ? local.outbox : []);
    assert.deepEqual(pending.forwarded, channel === 'gray' ? redirected.forwarded : []);
  }
  for (const [decision, expected] of [['approve', 'OPEN'], ['reject', 'REJECTED']]) {
    const accepted = replayDecision('PENDING', decision);
    assert.equal(accepted.result, 'HANDLED');
    assert.deepEqual(accepted.cases, { [caseId]: expected });
    assert.deepEqual(accepted.outbox, []);
    for (const state of ['NONE', 'OPEN', 'REJECTED']) {
      const late = replayDecision(state, decision);
      assert.equal(late.result, 'IGNORED');
      assert.equal(late.cases[caseId] ?? 'NONE', state);
    }
  }
  for (const [options, result] of [[{ saveOnly: true }, { id: 'linked-card' }], [{ unbound: true }, 'BINDING_REQUIRED'],
    [{ reusable: true }, 'OPEN']]) {
    const observed = replayEnrollment('ordinary', options);
    assert.deepEqual(observed.result, result);
    assert.deepEqual(observed.outbox, []);
    assert.deepEqual(observed.forwarded, []);
  }
}
