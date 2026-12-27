import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Portal } from '../raw/portal.mjs';
import { connect as f1 } from '../raw/f1.mjs';
import { connect as f2 } from '../raw/f2.mjs';
import { register } from '../raw/registry.mjs';
import { authorizationTrace, enrollment, misplacedKeys, receipt } from './cases.mjs';
import { compare, compareTrace } from './grade.mjs';

function assemble({ version = 'f1', setting = 'standard', inactive = false, reusable = false } = {}) {
  const settings = JSON.parse(readFileSync(new URL(`../raw/${setting}/settings.json`, import.meta.url), 'utf8'));
  const state = {
    bindings: { b1: inactive ? 'RETIRED' : 'ACTIVE' }, cases: {},
    reusable: reusable ? ['b1'] : [], outbox: [], forwarded: [],
  };
  const registry = register(state, settings.extra);
  const keys = [];
  const trackedRegistry = { find(key) { keys.push(key); return registry.find(key); } };
  const request = version === 'f1' ? f1(trackedRegistry) : f2(trackedRegistry, settings);
  return { state, request, registry, keys };
}

for (const example of enrollment) {
  test(example.id, () => {
    const { state, request, keys } = assemble(example);
    const result = request('pay', 'enroll', { channel: example.channel, linkId: 'b1', caseId: 'c1' });
    const { cases, outbox, forwarded } = state;
    assert.deepEqual(keys, [example.expected.key]);
    assert.deepEqual({ result, cases, outbox, forwarded }, {
      result: example.expected.result, cases: example.expected.cases,
      outbox: example.expected.outbox, forwarded: example.expected.forwarded,
    });
  });
}

test('direct save, alias, same-name logger and pair-key exclusions', () => {
  const { state, request, registry, keys } = assemble();
  const log = [];
  const portal = new Portal(request, { request: (...args) => log.push(args) });
  assert.deepEqual(portal.save('only'), { id: 'only' });
  assert.deepEqual(state.cases, {});
  assert.deepEqual(state.outbox, []);
  assert.equal(portal.open('bound', 'separate-case', 'gray'), 'PENDING');
  assert.deepEqual(keys, [['cards', 'bind'], ['cards', 'bind'], ['pay', 'enroll']]);
  assert.deepEqual(log, [['pay', 'enroll']]);
  assert.deepEqual(state.outbox, [{ type: 'grant.requested.v1', linkId: 'bound', caseId: 'separate-case' }]);
  for (const example of misplacedKeys) {
    const { registry, request, state } = assemble();
    const result = example.key.length === 1
      ? registry.find(example.key)?.({}) ?? 'UNMATCHED'
      : request(...example.key, { link: 'x', linkId: 'b1', caseId: 'x' });
    assert.equal(result, example.result, example.key.join('/'));
    assert.deepEqual(state, { bindings: { b1: 'ACTIVE' }, cases: {}, reusable: [], outbox: [], forwarded: [] });
  }
  assert.equal(request('cards', 'restore', { link: 'old', previous: 'RETIRED' }), 'RESTORED');
  assert.equal(state.bindings.old, 'RETIRED');
  assert.equal(registry.receive({ type: 'enroll', caseId: 'separate-case' }), 'UNMATCHED');
});

test('separate application IDs, no reply and late reply', () => {
  const { state, request, registry } = assemble();
  const operations = ['c1', 'c2'].map(caseId => request('pay', 'enroll', { caseId, linkId: 'b1' }));
  assert.deepEqual(state.cases, receipt.beforeReplies);
  for (const [caseId, decision] of [['c1', 'reject'], ['c1', 'approve'], ['c2', 'approve']]) {
    operations.push(registry.receive({ type: 'grant.decided.v1', caseId, decision }));
  }
  assert.deepEqual({ operations, cases: state.cases, outbox: state.outbox }, {
    operations: receipt.operations, cases: receipt.cases, outbox: receipt.outbox,
  });
});

test('first observed difference and independent denominators', () => {
  const expectations = authorizationTrace;
  const correct = Object.fromEntries(Object.entries(expectations).map(([stage, expected]) => [stage, {
    ...expected, witness: `synthetic-positive/${stage}`,
  }]));
  assert.deepEqual(compareTrace(expectations, correct).stages.map(stage => stage.status), Array(7).fill('complete'));

  const wrong = { ...correct, read: { ...correct.read, facts: { channel: 'gray', result: 'PENDING' } } };
  const readGap = compareTrace(expectations, wrong);
  assert.equal(readGap.firstDifference, 'read');
  assert.equal(readGap.recoveredAt, 'final-input');
  assert.equal(readGap.stages.find(row => row.stage === 'final-input').eligible, false);
  assert.equal(readGap.stages.find(row => row.stage === 'draft').eligible, true);

  const withGap = { ...correct, 'loaded-M': undefined, received: { ...correct.received, state: 'absent' } };
  const trace = compareTrace(expectations, withGap);
  assert.deepEqual(trace.unobservedBeforeDifference, ['loaded-M']);
  assert.equal(trace.firstDifference, 'received');

  const omittedByBoth = { ...correct, candidate: { ...correct.candidate, state: 'absent' } };
  for (const run of [omittedByBoth, { ...omittedByBoth }]) {
    assert.equal(compareTrace(expectations, run).firstDifference, 'candidate');
  }
  assert.equal(compare(expectations.K, { ...correct.K, evidence: 'source' }), 'insufficient-evidence');
  assert.equal(compare(expectations.K, { state: 'absent' }), 'insufficient-evidence');
});

test('unresolved effective scope and false association', () => {
  const limited = { state: 'unknown', facts: { limitation: 'effective selection unverified' }, evidence: 'source-scope' };
  const scoped = { ...limited, witness: 'synthetic-limited/visible-sources' };
  assert.equal(compare(limited, scoped), 'reasonable-unknown');
  assert.equal(compare(limited, { ...scoped, facts: { ...scoped.facts, hiddenCount: 1 } }), 'incorrect');
  assert.equal(compare(limited, { ...scoped, state: 'confirmed' }), 'unsupported');

  const expectedRoute = { state: 'confirmed', facts: { target: ['partner', 'enroll'] }, evidence: 'source-static' };
  assert.equal(compare(expectedRoute, {
    ...expectedRoute, facts: { target: ['pay', 'enroll'] }, witness: 'synthetic-wrong/route',
  }), 'mislinked');
  assert.equal(compare(expectedRoute, scoped), 'unresolved');
});
