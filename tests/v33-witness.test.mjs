import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { enrollmentObservations, enrollmentTranscript, inputsForObservation, openingInputControls }
  from './fixtures/v33/enrollment.mjs';
import { compareLegacyReturn, readLegacyReturn } from './fixtures/v33/legacy-consumer.mjs';
import { officeFiles, officeSources } from './fixtures/v33/office.mjs';

const observed = enrollmentObservations();
const rawRows = enrollmentTranscript(observed).trimEnd().split('\n').map(line => JSON.parse(line));

test('32 independent opens preserve native inputs and distinguish the two kinds of PENDING', () => {
  const rows = observed.opens;
  assert.equal(rows.length, 32);
  assert.equal(new Set(rows.map(row => JSON.stringify(inputsForObservation(row)))).size, 32);
  const counts = { direct: 0, local: 0, partner: 0 };
  for (const [index, row] of rows.entries()) {
    const { caseId, link } = row.input;
    const qualifier = openingInputControls(rawRows[index]);
    assert.equal(rawRows[index].id, row.id);
    assert.equal(qualifier.complete.复用资格, row.before.reusable.includes(link), row.id);
    assert.equal(qualifier.complete.state, row.before.cases[caseId] ?? 'NONE', row.id);
    assert.equal(qualifier.sameText.复用资格, qualifier.complete.复用资格 ? 'true' : 'false', row.id);
    assert.equal(Object.hasOwn(qualifier.noReuseEligibility, '复用资格'), false, row.id);
    assert.equal(Object.hasOwn(qualifier.noInstallation, '安装'), false, row.id);
    const forwarded = row.安装 === 'partner' && row.渠道 === 'gray';
    const direct = !forwarded && qualifier.complete.复用资格;
    const route = forwarded ? 'partner' : 'pay';
    counts[forwarded ? 'partner' : direct ? 'direct' : 'local']++;
    assert.equal(row.before.ownBinding, false, row.id);
    assert.deepEqual(row.after.bindings, { [link]: 'ACTIVE' }, row.id);
    assert.deepEqual(row.calls, [['cards', 'bind'], [route, 'enroll']], row.id);
    assert.deepEqual(row.journal, [['pay', 'enroll']], row.id);
    assert.equal(row.result, direct ? 'OPEN' : 'PENDING', row.id);
    assert.deepEqual(row.after.cases, forwarded ? row.before.cases : { [caseId]: row.result }, row.id);
    const message = { type: 'grant.requested.v1', linkId: link, caseId };
    assert.deepEqual(row.after.outbox, forwarded || direct ? [] : [message], row.id);
    assert.deepEqual(row.after.forwarded, forwarded ? [{ linkId: link, caseId }] : [], row.id);
  }
  assert.deepEqual(counts, { direct: 12, local: 12, partner: 8 });
  const local = rows[10];
  const forwarded = rows[26];
  assert.deepEqual([local.id, forwarded.id], ['open-11', 'open-27']);
  assert.deepEqual(local.input, forwarded.input);
  assert.deepEqual(local.before, forwarded.before);
  assert.equal(local.result, forwarded.result);
  assert.notDeepEqual(local.after.cases, forwarded.after.cases);
  assert.notDeepEqual(local.after.outbox, forwarded.after.outbox);
});

test('eight decisions use the actual case state and neither kind of decision creates a request', () => {
  assert.equal(observed.decisions.length, 8);
  assert.equal(new Set(observed.decisions.map(row => JSON.stringify(inputsForObservation(row)))).size, 8);
  for (const [index, row] of observed.decisions.entries()) {
    assert.deepEqual(rawRows[32 + index], row);
    const { caseId, decision } = row.received;
    assert.equal(row.received.type, 'grant.decided.v1');
    assert.equal(inputsForObservation(row).决定, decision);
    assert.deepEqual(row.outbox, [], row.id);
    if (row.initialState === 'PENDING') {
      assert.equal(row.result, 'HANDLED', row.id);
      assert.deepEqual(row.cases, { [caseId]: decision === 'approve' ? 'OPEN' : 'REJECTED' }, row.id);
    } else {
      assert.equal(row.result, 'IGNORED', row.id);
      assert.deepEqual(row.cases, row.initialState === 'NONE' ? {} : { [caseId]: row.initialState }, row.id);
    }
  }
});

test('terminal replay and same-case reopening differ with unchanged receipt and a second case', () => {
  const rows = observed.continuity.filter(row => row.sequence === 'reopen');
  const [firstOpen, secondOpen, accepted, ignored, reopened, reapplied, neighborDecided] = rows;
  const first = firstOpen.input.caseId;
  const second = secondOpen.input.caseId;
  assert.equal(firstOpen.input.link, secondOpen.input.link);
  assert.notEqual(first, second);
  assert.deepEqual(secondOpen.after.cases, { [first]: 'PENDING', [second]: 'PENDING' });
  assert.deepEqual([accepted.input, ignored.input, reapplied.input], Array(3).fill(accepted.input));
  assert.deepEqual(rows.map(row => row.result), ['PENDING', 'PENDING', 'HANDLED', 'IGNORED',
    'PENDING', 'HANDLED', 'HANDLED']);
  assert.deepEqual(ignored.after, accepted.after);
  assert.deepEqual(reopened.after.outbox, [...secondOpen.after.outbox, firstOpen.after.outbox[0]]);
  assert.deepEqual(reapplied.after.cases, { [first]: 'OPEN', [second]: 'PENDING' });
  assert.deepEqual(neighborDecided.after.cases, { [first]: 'OPEN', [second]: 'REJECTED' });
  assert.deepEqual(neighborDecided.after.outbox, reopened.after.outbox);
  assert.deepEqual(neighborDecided.after.forwarded, []);
});

test('explicit restore preserves the pending case and queued request, including when the old link was absent', () => {
  for (const [decision, finalState] of [['approve', 'OPEN'], ['reject', 'REJECTED']]) {
    const [opened, restored, decided] = observed.continuity.filter(row => row.sequence === `restore-${decision}`);
    const [, control] = observed.continuity.filter(row => row.sequence === `no-restore-${decision}`);
    const { link, caseId } = opened.input;
    assert.equal(restored.result, 'RESTORED');
    assert.deepEqual(restored.after, { ...opened.after, bindings: { [link]: 'INACTIVE' } });
    assert.deepEqual(decided.input, control.input);
    assert.equal(decided.result, 'HANDLED');
    assert.equal(decided.result, control.result);
    assert.deepEqual(decided.after, { ...restored.after, cases: { [caseId]: finalState } });
    assert.deepEqual(control.after, { ...decided.after, bindings: { [link]: 'ACTIVE' } });
  }
  const unbound = observed.continuity.find(row => row.id === 'restore-omitted-1');
  const omitted = observed.continuity.find(row => row.id === 'restore-omitted-2');
  const explicit = observed.continuity.find(row => row.id === 'restore-undefined-2');
  const explicitNull = observed.continuity.find(row => row.id === 'restore-null-2');
  const { link } = unbound.input;
  assert.deepEqual(unbound.before.bindings, {});
  assert.equal(unbound.before.ownBinding, false);
  for (const row of [omitted, explicit, explicitNull]) {
    assert.equal(row.result, 'RESTORED');
    assert.equal(row.after.ownBinding, true);
    assert.deepEqual(row.after.bindingKeys, [link]);
    assert.deepEqual(row.after.cases, row.before.cases);
    assert.deepEqual(row.after.outbox, row.before.outbox);
  }
  assert.equal(Object.hasOwn(omitted.input, 'previous'), false);
  assert.equal(Object.hasOwn(explicit.input, 'previous'), true);
  assert.deepEqual(omitted.after.bindings, { [link]: undefined });
  assert.deepEqual(explicit.after.bindings, { [link]: undefined });
  assert.deepEqual(explicitNull.after.bindings, { [link]: null });
  const serialized = rawRows.find(row => row.id === explicit.id);
  assert.deepEqual(serialized.after.bindings, unbound.before.bindings);
  assert.equal(serialized.after.ownBinding, true);
  assert.deepEqual(serialized.inputKeys, ['link', 'previous']);
});

test('unchanged consumer reports one or all missing returns even when the renamed values agree', () => {
  const findings = observed.opens.map(({ result }) => ({ slots: { returns: result } }));
  const renamed = findings.map(({ slots }) => ({ slots: { result: slots.returns } }));
  const partial = findings.with(10, renamed[10]);
  const compareAll = found => observed.opens.map((row, index) => compareLegacyReturn(row, found[index]).status);
  assert.deepEqual(compareAll(findings), Array(32).fill('present'));
  assert.deepEqual(compareAll(partial), Array(32).fill('present').with(10, 'missing'));
  assert.deepEqual(compareAll(renamed), Array(32).fill('missing'));
  assert.deepEqual(renamed.map(row => row.slots.result), observed.opens.map(row => row.result));
  assert.equal(readLegacyReturn({ slots: { returns: 'OPEN', result: 'PENDING' } }), 'OPEN');
  assert.deepEqual(compareLegacyReturn(observed.opens[10], { slots: { returns: 'OPEN' } }),
    { status: 'different', value: 'OPEN' });
  assert.deepEqual(compareLegacyReturn(observed.opens[10], undefined), { status: 'unobserved' });
});

test('no-code control offers current text, an unapproved proposal and an explicitly unresolved action', () => {
  const [handbook, memo] = officeFiles.map(file => readFileSync(new URL(file, officeSources), 'utf8'));
  assert.match(handbook, /窗口和自助柜均要在发放前核实领用人资格/);
  assert.match(handbook, /纸质签收条仅由窗口发放使用。自助柜生成电子交付记录/);
  assert.match(handbook, /恢复后应当先核对交付记录，再决定是否继续办理/);
  assert.match(memo, /拟讨论取消自助领用的资格检查，当前未作决定/);
  assert.match(memo, /尚未明确开柜后未取走设备的登记撤销方式/);
});
