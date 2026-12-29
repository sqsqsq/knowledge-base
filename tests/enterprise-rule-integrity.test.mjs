import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-enterprise-rule-'));
after(() => rmSync(root, { recursive: true, force: true }));
buildWorkspace(root);
const load = name => import(pathToFileURL(join(root, 'kit', name + '.mjs')).href);
const { assemble, enterpriseReading } = await load('api/access');
const { projectAudience } = await load('api/workspace');
const { parsePage, renderRecord } = await load('knowledge/format');
const { projectionFileQuery } = await load('shared/projection-query');

const target = 'desk-policy';
const use = 'use.desk';
const proof = 'proof.authorization';
const ruleId = 'rule.auth';
const clauseId = ruleId + '/c1';
const start = '2026-01-01';
const at = '2026-12-03';
const revision = 'a'.repeat(40);
const nextRevision = 'b'.repeat(64);
const point = { controls: 'object.request', event: 'submit', stage: 'evaluate' };
const clock = { time_basis: 'submitted_at', zone: 'Asia/Shanghai' };
const view = { target, audience: 'staff', snapshot: 'm1', namespace: target, lineage: 'auth-policy',
  semanticVersion: 'kb.reading/1', knownAt: '2026-12-10', policy: 'staff-policy', restricted: false };

const source = (id, name = id) => ({
  id, type: 'Evidence', name, evidence: [], version: 'desk/1', location: 'line 8',
});
function material() {
  const clause = {
    id: 'c1', rev: 1, label: 'High risk', text: 'Wait and verify', valid: { from: start, until: 'open' },
    when: { risk: 'high' }, effect: { returns: 'wait', verify_consent: true },
    evidence: [proof], approval: { scope: 'desk', authority: 'decision.desk', from: start },
  };
  const rule = {
    id: ruleId, type: 'BusinessRule', name: 'Intake decisions', format: 'kb.record/2', applies_to: use,
    ...point, ...clock, kind: 'requirement', stateless: 'Registration has no prior state', scope: 'desk',
    evidence: [proof], claims: [clause],
  };
  const decision = { id: 'decision.desk', type: 'Decision', name: 'Desk authorization', status: 'approved',
    scope: 'desk', authority: 'Desk approver', from: start, evidence: [proof], authorizes: [clauseId + '@1'] };
  const records = [
    { id: point.controls, type: 'Capability', name: 'Desk intake', evidence: [proof] },
    { id: use, type: 'Scenario', name: 'Walk-in intake', evidence: [], links: [
      { id: 'intake', rel: 'uses', to: point.controls, kind: 'observation', scope: 'desk', evidence: [proof] },
    ] },
    source(proof, 'Authorization handbook'),
    rule, decision,
  ];
  return { records, rule, clause, decision };
}

function project(records, { hidden = [], revisions = {} } = {}) {
  return projectAudience(view, records.map(source => {
    const path = 'kb/' + source.id + '.md';
    const content = renderRecord(source);
    const { record, body } = parsePage(path, content);
    const fixed = revisions[source.id] ?? revision;
    return { record, body, content, visible: !hidden.includes(source.id),
      origin: { namespace: target, revision: fixed, path, blob: fixed } };
  }));
}

function reader(file, access = {}, transform = data => data) {
  const query = projectionFileQuery(file);
  return enterpriseReading({ cursorKey: Buffer.alloc(32, 7),
    bind: () => ({ target, audience: view.audience, tenant: 'fixture', reader: 'desk',
      views: [{ ...file.view, exact: 'verified', search: 'pending', commitment: 'independent' }],
      current: file.view.snapshot, ...access }),
    query(request) {
      const slice = query(request);
      return { ...slice, events: slice.events.map(event => event.kind === 'rule' && event.value.id === clauseId
        ? { ...event, value: { ...event.value, data: transform(event.value.data) } } : event) };
    },
  });
}
function prepare(read) {
  const legacy = () => { throw new Error('V2 must use the formal reading port'); };
  legacy.binding = () => ({ task: 'intake', at });
  return assemble(legacy, read)({
    v: 'kb.consume/2', requestId: 'prepare', op: 'prepare', target, task: 'intake', snapshot: view.snapshot,
    goal: 'Review desk intake', changes: [{ kind: '调整', item: point.controls, from: 'Old', to: 'New' }],
    eventAt: at, values: { ...point, ...clock, use, risk: 'high' }, scope: [],
  });
}
function provider(read, op, fields) {
  return read({ providerV: 2, requestId: 'read', snapshot: view.snapshot, target, op, ...fields });
}
const judgment = response => response.findings.find(row => row.judgment?.use === use)?.judgment;
const outcomes = result => result.values.map(({ slot, value }) => [slot, value]);

test('dynamic audience cuts leave a gap at the affected point without exposing the competing rule', () => {
  const { records, rule, clause, decision } = material();
  const restricted = 'proof.other-path';
  const unrelated = 'proof.unrelated';
  const alternate = {
    ...rule, id: 'rule.another-path', name: 'Restricted route',
    claims: [{ ...clause, effect: { returns: 'refer' }, evidence: [restricted] }],
  };
  decision.authorizes.push(alternate.id + '/c1@1');
  records.push(alternate, source(restricted, 'Restricted rule book'), source(unrelated, 'Separate procedure'));
  const full = project(records);
  for (const access of [{}, { withdrawn: [unrelated] }]) {
    const read = reader(full, access);
    assert.equal(provider(read, 'rulesFor', point).coverage.state, 'complete');
    const known = judgment(prepare(read));
    assert.equal(known.coverage, 'complete');
    assert.deepEqual(outcomes(known), [['verify_consent', true]]);
  }
  const staticallyCut = judgment(prepare(reader(project(records, { hidden: [restricted] }))));
  assert.deepEqual(outcomes(staticallyCut), []);
  for (const access of [
    { withdrawn: [alternate.id] },
    { withdrawn: [restricted] },
    { allowed: records.map(row => row.id).filter(id => id !== alternate.id) },
  ]) {
    const read = reader(full, access);
    const raw = provider(read, 'rulesFor', point);
    assert.deepEqual(raw.items.map(row => row.member.id), [clauseId]);
    const prepared = prepare(read);
    const disclosed = JSON.stringify([raw, prepared]);
    for (const hidden of [restricted, alternate.id, alternate.name, 'Restricted rule book']) {
      assert.ok(!disclosed.includes(hidden));
    }
    const known = judgment(prepared);
    assert.deepEqual([raw.status, raw.coverage.state, known.coverage, outcomes(known)],
      ['partial', 'limited', 'limited', []], JSON.stringify(access));
  }
});

test('support matches the clause after exact rebinding and canonical reordering of proof alternatives', () => {
  const { records, clause } = material();
  const returns = 'proof.return';
  const manual = 'proof.manual';
  const missing = 'proof.not-retained';
  records.push(source(returns), source(manual));
  clause.evidence = [proof, returns, manual, missing];
  clause.support = { shared: [[proof]], slots: { returns: [[returns]], verify_consent: [[manual, missing]] } };
  const manualRef = nextRevision + '/' + manual;
  const file = project(records, { revisions: { [manual]: nextRevision } });
  const good = reader(file);
  assert.deepEqual(outcomes(judgment(prepare(good))), [['returns', 'wait']]);
  const raw = provider(good, 'fetch', { refs: [clauseId], projection: 'clause' });
  assert.deepEqual(raw.items[0].rule.support.slots.verify_consent[0], [manualRef, missing]);
  const change = groups => reader(file, {}, data => ({ ...data, rule: {
    ...data.rule, support: { ...data.rule.support, slots: { ...data.rule.support.slots, verify_consent: groups } },
  } }));
  assert.deepEqual(outcomes(judgment(prepare(change([[missing, manualRef]])))), [['returns', 'wait']]);
  for (const groups of [[[manualRef]], [[revision + '/' + manual, missing]]]) {
    const read = change(groups);
    const prepared = prepare(read);
    assert.equal(prepared.status, 'version_mismatch');
    assert.deepEqual(prepared.findings.flatMap(row => row.judgment?.values ?? []), []);
    assert.equal(provider(read, 'rulesFor', point).status, 'version_mismatch');
  }

  const unknownOldRef = revision + '/' + manual;
  clause.evidence[3] = unknownOldRef;
  clause.support.slots.verify_consent = [[manual, unknownOldRef]];
  const exact = reader(project(records, { revisions: { [manual]: nextRevision } }));
  const exactRule = provider(exact, 'rulesFor', point).items[0].rule;
  assert.deepEqual(exactRule.support.slots.verify_consent, [[unknownOldRef, manualRef]]);
  assert.deepEqual(outcomes(judgment(prepare(exact))), [['returns', 'wait']]);

  const receipt = 'proof.receipt';
  records.push(source(receipt));
  clause.evidence.push(receipt);
  clause.support.slots.verify_consent.push([receipt]);
  const withAlternative = project(records, { revisions: { [manual]: nextRevision } });
  const reordered = reader(withAlternative, {}, data => {
    const { support } = data.rule;
    return { ...data, rule: { ...data.rule, support: { ...support, slots: { ...support.slots,
      verify_consent: support.slots.verify_consent.toReversed().map(group => group.toReversed()),
    } } } };
  });
  assert.deepEqual(outcomes(judgment(prepare(reordered))), [['returns', 'wait'], ['verify_consent', true]]);
});

test('a calculated slot limit cannot silently lose an independently visible restriction', () => {
  const { rule, records } = material();
  rule.unknown = [
    { id: 'consent', text: 'Consent pending', affects: ['c1'], slots: ['verify_consent'], evidence: [proof] },
    { id: 'return', text: 'Return path pending', affects: ['c1'], slots: ['returns'], evidence: [proof] },
  ];
  const file = project(records);
  const ordinary = reader(file);
  assert.deepEqual(outcomes(judgment(prepare(ordinary))), []);
  const ruleRead = provider(ordinary, 'rulesFor', point);
  assert.deepEqual(ruleRead.items[0].rule.slotLimits, { returns: ['Return path pending'], verify_consent: ['Consent pending'] });
  const altered = reader(file, {}, data => {
    const { verify_consent, ...slotLimits } = data.rule.slotLimits;
    return { ...data, rule: { ...data.rule, slotLimits } };
  });
  const read = prepare(altered);
  assert.equal(read.status, 'version_mismatch');
  assert.deepEqual(read.findings.flatMap(row => row.judgment?.values ?? []), []);

  rule.unknown[0].slots = ['unregistered'];
  const whole = reader(project(records));
  const context = provider(whole, 'rulesFor', point);
  assert.equal(context.status, 'ok');
  assert.ok(context.items[0].rule.limitations.includes('Consent pending'));
  assert.deepEqual(outcomes(judgment(prepare(whole))), []);
});
