import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { compile } from '../scripts/build.mjs';

const kit = mkdtempSync(join(tmpdir(), 'kb-use-comparison-'));
after(() => rmSync(kit, { recursive: true, force: true }));
compile(kit, 'tsconfig.json', { version: '0.4.0' });
const moduleAt = path => import(pathToFileURL(join(kit, 'kit', path)).href);
const { compareUseChecks, useCheckInputFields, useCheckOccurrenceInputs } = await moduleAt('app/production/use-check-comparison.mjs');
const { assessment } = await moduleAt('app/consumption/assessment.mjs');
const { ruleInput } = await moduleAt('knowledge/projection/clauses.mjs');
const { candidateView } = await moduleAt('adapters/providers/candidate.mjs');
const { readerV2 } = await moduleAt('access/reading.mjs');
const { readTrialQuestion } = await moduleAt('api/try-read.mjs');
const { authorizedScopeGap } = await moduleAt('ports/reading.mjs');
const { advanceUseCheck } = await moduleAt('app/production/use-check.mjs');

const member = 'rule.lamp/activate';
const other = 'rule.lamp/inspect';
const ref = 'ev.lamp-activation';
const point = { controls: 'object.lamp', event: 'activate', stage: 'after-request', use: 'use.lending' };
const eventAt = '2026-05-02';
const position = { source: 'sample', path: 'activation.jsonl', snapshot: 'frozen', version: 'blob', lines: '4-4' };
const fields = { eligible: 'can_lend', shelf: 'label', power: 'watts', state: 'initial' };
const when = { eligible: true, shelf: '01', power: 18 };
const occurrence = { ref, position, memberRef: member, role: 'positive', point, eventAt,
  actual: { can_lend: true, label: '01', watts: 18, initial: 'OFF', final: 'ON' } };

function progress(items) {
  return advanceUseCheck({ items, at: 'review-1', input: 'lamp-input', remaining: 0,
    binding: { workspace: 'fixture', task: 'lamp', scope: 'lending', subject: { kind: 'candidate' }, revision: 'current' } });
}

function clause(id, effect, predicate = when) {
  return { id, label: '借出照明器', kind: 'implementation', text: '确认后点亮', scope: '示例仓库',
    evidence: [ref], when: predicate, state: ['OFF'], effect };
}

function page(...claims) {
  return { path: 'kb/lamp.md', record: { id: 'rule.lamp', name: '照明器操作', type: 'BusinessRule', format: 'kb.record/2',
    controls: point.controls, event: point.event, stage: point.stage, time_basis: 'event', zone: 'UTC', evidence: [], claims } };
}

function read(input, selected, { rows = [], status = 'ok', about = point, route = 'diagnostic', at = eventAt } = {}) {
  const question = { id: 'recheck-' + about.use, question: '借出照明器时如何处理？', role: '核对', purpose: 'explain', inputs: input };
  const rules = [selected, ...rows].map(rule => ({ rule, uses: [about.use], priorities: [], searches: ['exact point'] }));
  const local = { rules, limits: new Set(), evidence: new Map([[ref, true]]) };
  const scope = [{ use: about.use, state: '待定' }];
  return { eventAt: at, observation: { question, route, refs: [ref, member], result: { questionId: question.id, status,
    findings: assessment(local, scope, input, at).map(judgment => ({ judgment })), materials: [], gaps: [], next: null } } };
}

test('slot changes are scoped to the branch, including the last slot and valid custom slots', () => {
  const previous = page(clause('activate', { returns: 'ON', indicator: false }),
    clause('inspect', { returns: 'READ', result: 'VISUAL', indicator: false }));
  const revised = page(clause('activate', { result: 'ON', indicator: false }), previous.record.claims[1]);
  const beforeRevision = 'a'.repeat(40);
  const afterRevision = 'b'.repeat(64);
  const beforeRef = beforeRevision + '/' + member;
  const afterRef = afterRevision + '/' + member;
  const [change, ...rest] = compareUseChecks({ basis: 'prepared', before: [previous], after: [revised], beforeRevision, afterRevision });
  assert.deepEqual(rest, []);
  assert.deepEqual(change.refs, [beforeRef, afterRef]);
  assert.equal(change.basis, 'prepared');
  assert.equal(change.observation, 'different');
  assert.match(change.summary, /移除 returns.*新增 result/);
  assert.equal(change.before.ref, beforeRef);
  assert.deepEqual(change.after, { ref: afterRef, slots: Object.assign(Object.create(null), { result: 'ON', indicator: false }),
    removed: ['returns'], added: ['result'], changed: [], contextChanged: false });
  const [removed] = compareUseChecks({ before: [page(clause('activate', { returns: 'ON' }))],
    after: [page(clause('activate', undefined))] });
  assert.deepEqual(removed.after.removed, ['returns']);
  const [opaque] = compareUseChecks({ before: [previous], after: [page(clause('activate', '未经结构化的原话'), previous.record.claims[1])] });
  assert.equal(opaque.observation, 'incomplete');
  assert.equal(opaque.after, undefined);
});

test('same label or evidence cannot stand in for a unique accepted replacement', () => {
  const before = [page(clause('activate', { returns: 'ON' }))];
  const after = [page(clause('inspect', { result: 'ON' }), clause('audit', { result: 'ON' }))];
  const [unpaired] = compareUseChecks({ before, after });
  assert.equal(unpaired.observation, 'incomplete');
  const [paired] = compareUseChecks({ before, after, replacements: [{ before: member, after: other }] });
  assert.deepEqual(paired.refs, [member, other]);
  assert.deepEqual(paired.after.removed, ['returns']);
  const [ambiguous] = compareUseChecks({ before, after, replacements: [
    { before: member, after: other }, { before: member, after: 'rule.lamp/audit' },
  ] });
  assert.equal(ambiguous.observation, 'incomplete');
  assert.deepEqual(compareUseChecks({ before }), []);
});

test('a shared evidence replacement is reported once with a few before and after references', () => {
  const beforeRevision = 'a'.repeat(40);
  const afterRevision = 'b'.repeat(64);
  const common = ['ev.manual', 'ev.call-range'];
  const claims = Array.from({ length: 6 }, (_, index) => ({
    ...clause('case-' + index, { returns: 'ON' }, { ...when, shelf: String(index), eligible: 'true' }),
    evidence: ['ev.manual', 'ev.call-' + index],
  }));
  const revised = claims.map((claim, index) => ({ ...claim, when: { ...claim.when, eligible: true },
    id: index === 0 ? 'replacement' : claim.id, effect: index === 1 ? { result: 'ON' } : claim.effect,
    evidence: index % 2 ? [...common].reverse() : common }));
  const comparisons = compareUseChecks({ basis: 'prepared', before: [page(...claims)], after: [page(...revised)],
    beforeRevision, afterRevision, replacements: [{ before: 'rule.lamp/case-0', after: 'rule.lamp/replacement' }] });
  const [slots, shared] = comparisons;
  assert.equal(comparisons.length, 2);
  assert.deepEqual(slots.after.removed, ['returns']);
  assert.equal(shared.kind, 'contract');
  assert.equal(shared.basis, 'prepared');
  assert.equal(shared.observation, 'different');
  assert.equal(shared.support, 'computed');
  assert.equal(shared.outcome, undefined);
  assert.equal(shared.before.count, 6);
  assert.deepEqual(shared.after.evidence, ['ev.call-range', 'ev.manual']);
  assert.ok(shared.refs.length >= 2 && shared.refs.length <= 4);
  assert.ok(shared.refs.includes(beforeRevision + '/rule.lamp/case-0'));
  assert.ok(shared.refs.includes(afterRevision + '/rule.lamp/replacement'));
  assert.ok(shared.before.members.some(row => row.evidence.includes('ev.call-0')));
  assert.match(shared.summary, /共同引用.*定位/);
  const summary = progress(comparisons).summary;
  assert.equal(summary.items.find(item => item.id === shared.id)?.outcome, 'unknown');
  assert.ok(summary.items.some(item => item.id === slots.id));
});

test('ordinary shared evidence, retained individual references and unrelated or unpaired branches stay quiet', () => {
  const original = [
    { ...clause('first', { returns: 'ON' }), evidence: ['ev.first'] },
    { ...clause('second', { returns: 'ON' }), evidence: ['ev.second'] },
  ];
  const common = ['ev.range'];
  const shared = original.map(row => ({ ...row, evidence: common }));
  const retained = original.map(row => ({ ...row, evidence: [...row.evidence, ...common] }));
  const both = (previous, current) => compareUseChecks({ before: [page(...previous)], after: [page(...current)] });
  assert.deepEqual(both(original, retained), []);
  assert.deepEqual(both(shared, shared.map(row => ({ ...row, evidence: ['ev.updated-rule'] }))), []);
  assert.deepEqual(both(original, [shared[0], original[1]]), []);
  assert.deepEqual(both(original, [{ ...shared[0], evidence: [] }, { ...shared[1], evidence: [] }]), []);
  assert.deepEqual(both(original, original.map((row, index) => ({ ...row,
    evidence: ['a'.repeat(40) + '/ev.' + (index === 0 ? 'first' : 'second'), ...common] }))), []);
  const otherPoint = (rows, index) => rows.map((row, i) => i === index ? { ...row, event: 'inspect' } : row);
  assert.deepEqual(both(otherPoint(original, 1), otherPoint(shared, 1)), []);
  assert.deepEqual(both(original, otherPoint(shared, 1)), []);
  const noPair = both(original, shared.map(row => ({ ...row, id: row.id + '-unpaired' })));
  assert.ok(noPair.every(item => item.observation === 'incomplete'));
  assert.deepEqual(compareUseChecks({ before: [page(...original)] }), []);
  const withoutStage = (...rows) => {
    const recordPage = page(...rows);
    return { ...recordPage, record: { ...recordPage.record, stage: undefined } };
  };
  const composed = rows => rows.map((row, index) => {
    const recordPage = withoutStage(row);
    return { ...recordPage, record: { ...recordPage.record, id: 'rule.lamp-' + index } };
  });
  assert.equal(compareUseChecks({ before: [withoutStage(...original)], after: [withoutStage(...shared)] }).length, 1);
  assert.deepEqual(compareUseChecks({ before: composed(original), after: composed(shared) }), []);
});

test('evidence used by ordinary claims or a different use can still distinguish the original branches', () => {
  const original = ['first', 'second'].map(id => ({ ...clause(id, { returns: 'ON' }),
    applies_to: ['use.lending'], evidence: ['ev.' + id] }));
  const revised = original.map(row => ({ ...row, evidence: ['ev.range'] }));
  const statements = { path: 'kb/lamp-notes.md', record: { id: 'object.lamp-notes', name: '照明器说明',
    type: 'Capability', evidence: [], claims: original.map(({ id, text, label, scope, evidence }) =>
      ({ id, text, label, scope, evidence, kind: 'observation' })) } };
  const audit = original.map(row => ({ ...row, id: row.id + '-audit', applies_to: ['use.audit'] }));
  for (const [otherUses, context] of [[[], [statements]], [audit, []]]) {
    const [notice, ...remaining] = compareUseChecks({ before: [page(...original, ...otherUses), ...context],
      after: [page(...revised, ...otherUses), ...context] });
    assert.deepEqual(remaining, []);
    assert.equal(notice?.before.count, 2);
    assert.equal(notice.point.use, 'use.lending');
  }
  const sameUse = audit.map(row => ({ ...row, applies_to: ['use.lending'] }));
  assert.deepEqual(compareUseChecks({ before: [page(...original, ...sameUse)], after: [page(...revised, ...sameUse)] }), []);
});

test('the same occurred input goes through ordinary typed judgments, separately per use', () => {
  const previous = clause('activate', { returns: 'ON' }, { ...when, eligible: 'true' });
  const revised = clause('activate', { returns: 'ON' });
  const record = page(revised).record;
  const oldRule = ruleInput(record, previous);
  const newRule = ruleInput(record, revised);
  assert.deepEqual(useCheckInputFields(newRule), ['eligible', 'power', 'shelf', 'state']);
  assert.equal(useCheckOccurrenceInputs(occurrence), undefined);
  const input = useCheckOccurrenceInputs(occurrence, fields);
  assert.deepEqual(input, { eligible: true, shelf: '01', power: 18, state: 'OFF' });
  const first = { occurrence, fields, questionId: 'unchanged-original-question', before: read(input, oldRule) };
  const anotherPoint = { ...point, use: 'use.audit' };
  const [fixed, stillExcluded] = compareUseChecks({ occurrences: [
    { ...first, after: read(input, newRule) },
    { ...first, occurrence: { ...occurrence, point: anotherPoint }, before: read(input, oldRule, { about: anotherPoint }),
      after: read(input, oldRule, { about: anotherPoint }) },
  ] });
  assert.equal(fixed.questionId, 'unchanged-original-question');
  assert.match(fixed.after.questionId, /recheck/);
  assert.deepEqual(fixed.before.different, ['eligible']);
  assert.equal(fixed.before.state, 'excluded');
  assert.equal(fixed.observation, 'present');
  assert.deepEqual(fixed.after.values, []);
  assert.equal(stillExcluded.observation, 'different');
  assert.equal(stillExcluded.point.use, 'use.audit');
  assert.notEqual(fixed.id, stillExcluded.id);
  assert.match(stillExcluded.summary, /eligible/);
  assert.equal(fixed.coverage, 'complete');
  assert.equal(stillExcluded.coverage, 'complete');
  const checked = progress([fixed, stillExcluded]);
  assert.equal(checked.summary.counts.unresolved, 1);
  assert.equal(checked.summary.items.find(item => item.id === fixed.id).outcome, 'supported');
  assert.equal(checked.items.find(item => item.id === stillExcluded.id).outcome, 'unknown');

  const textual = { ...occurrence, actual: { ...occurrence.actual, can_lend: 'true' } };
  const textInput = useCheckOccurrenceInputs(textual, fields);
  assert.equal(textInput.eligible, 'true');
  const [kept] = compareUseChecks({ occurrences: [{ occurrence: textual, fields, after: read(textInput, oldRule) }] });
  assert.equal(kept.observation, 'present');
});

test('a known positive mismatch requires ordinary readback, complete inputs, a matching point and evidence', () => {
  const branch = clause('activate', { returns: 'ON' }, { ...when, eligible: 'true' });
  const record = page(branch).record;
  const selected = ruleInput(record, branch);
  const input = useCheckOccurrenceInputs(occurrence, fields);
  const noValues = { ...occurrence, actual: { can_lend: true, label: null, initial: 'OFF' } };
  const emptyInput = useCheckOccurrenceInputs(noValues, fields);
  const wrongPoint = { ...selected, stage: 'before-request' };
  const unapproved = ruleInput(record, { ...branch, kind: 'requirement', from: '2026-01-01', when });
  const expired = { ...selected, from: '2026-01-01', until: '2026-02-01' };
  const first = { occurrence, fields };
  const limited = read(input, selected, { status: 'partial' });
  limited.observation.limit = 'response_budget';
  const replies = compareUseChecks({ occurrences: [
    { ...first, occurrence: { ...occurrence, role: 'background' }, after: read(input, selected) },
    { ...first, occurrence: { ...occurrence, role: 'counterexample' }, after: read(input, selected) },
    { ...first, after: limited },
    { ...first, after: read(input, selected, { status: 'version_mismatch' }) },
    { ...first, after: read(input, selected, { route: 'natural' }) },
    { ...first, after: read(input, wrongPoint) },
    { ...first, after: read(input, { ...selected, evidence: ['ev.other'] }) },
    { ...first, after: read({ ...input, eligible: 'true' }, selected) },
    { ...first, after: read(input, unapproved) },
    { ...first, after: read(input, expired) },
    { ...first, occurrence: noValues, after: read(emptyInput, selected) },
    first,
  ] });
  assert.ok(replies.slice(0, -1).every(item => item.observation === 'incomplete'));
  assert.equal(replies[8].after.values, undefined);
  assert.ok(replies[8].after.missing.includes('批准依据'));
  assert.deepEqual(replies[10].after.inputGaps, { missing: ['power'], empty: ['shelf'], unsupported: [] });
  assert.equal(replies[11].observation, 'unobserved');
});

test('actual candidate consume returns partial for an unrelated unknown without losing an exact result', () => {
  const version = 'a'.repeat(40);
  const question = { id: 'position-read', purpose: 'explain', role: '仓库值班员', question: '借灯',
    inputs: useCheckOccurrenceInputs(occurrence, fields) };
  const input = outcome => {
    const selected = clause('activate', { returns: 'ON' }, { ...when, eligible: outcome });
    const unrelated = { ...clause('inspect', { returns: 'LOOK' }, { inspection: true }), event: 'inspect' };
    const businessRules = page({ ...selected, applies_to: [point.use] }, { ...unrelated, applies_to: [point.use] });
    const rows = [businessRules, ...[
      { id: point.use, type: 'Scenario', name: question.question,
        links: [{ id: 'use-lamp', kind: 'implementation', scope: '示例仓库', rel: 'uses', to: point.controls, evidence: [ref] }] },
      { id: point.controls, type: 'Capability', name: '照明器操作' },
      { id: ref, type: 'Evidence', name: '合成观察' },
    ].map(record => ({ path: 'kb/' + record.id + '.md', record: { evidence: [ref], ...record } }))];
    return { task: { workspace: 'demo', task: 'lamp', guide: 'test' }, pages: rows, contentRevision: version + outcome,
      blocked: new Set(), withheld: new Set(), changed: new Set(), affected: new Map(), evidence: new Map(),
      byId: new Map(rows.map(({ record }) => [record.id, record])), owner: id => id.split('/')[0] };
  };
  const trial = (outcome, grant, limitedPoint = false) => {
    const contents = input(outcome);
    if (limitedPoint) contents.affected.set(point.controls, [{ from: 'rule.lamp', issue: 'pending' }]);
    const view = candidateView(contents, grant);
    const send = readerV2(view.read(Buffer.alloc(32), question.id));
    const result = readTrialQuestion(question, send, view, question.id, new Set(), { point, eventAt });
    return { eventAt, observation: { question, route: 'diagnostic', refs: [ref], result } };
  };
  const before = trial('true');
  const after = trial(true);
  assert.equal(after.observation.result.status, 'partial');
  const judgments = after.observation.result.findings.flatMap(row => row.judgment ? [row.judgment] : []);
  assert.ok(judgments.some(group => group.findings.some(row => row.rule.id === other && row.state === 'unknown')));
  assert.ok(judgments.some(group => group.coverage === 'complete' &&
    group.findings.some(row => row.rule.id === member && row.state === 'hit')));
  const [corrected] = compareUseChecks({ occurrences: [{ occurrence, fields, before, after }] });
  assert.equal(corrected.before.state, 'excluded');
  assert.equal(corrected.observation, 'present');
  assert.equal(progress([corrected]).summary.stop, 'complete');

  const restricted = trial(true, { actor: 'reader', scope: 'limited', disclose: row => row.member !== other });
  assert.ok(restricted.observation.result.gaps.includes(authorizedScopeGap));
  const [noClaim] = compareUseChecks({ occurrences: [{ occurrence, fields, after: restricted }] });
  assert.equal(noClaim.observation, 'incomplete');
  const limited = trial(true, undefined, true);
  assert.ok(limited.observation.result.findings.some(row => row.judgment?.coverage === 'limited' &&
    row.judgment.findings.some(finding => finding.rule.id === member)));
  const [notCovered] = compareUseChecks({ occurrences: [{ occurrence, fields, after: limited }] });
  assert.equal(notCovered.observation, 'incomplete');
});

test('ordinary readback preserves definite conflicts and leaves possible conflicts unresolved', () => {
  const implementation = clause('activate', { returns: 'ON' });
  const base = ruleInput(page(implementation).record, implementation);
  const approved = { ...base, kind: 'requirement', effective: { scope: base.scope, authority: 'decision.lent', from: '2026-01-01' } };
  const competing = { ...approved, id: other, effect: { returns: 'OFF' } };
  const input = useCheckOccurrenceInputs(occurrence, fields);
  const [conflict] = compareUseChecks({ occurrences: [{ occurrence, fields, after: read(input, approved, { rows: [competing] }) }] });
  assert.equal(conflict.observation, 'incomplete');
  assert.match(conflict.after.reason, /冲突/);
  assert.equal(conflict.outcome, 'conflict');
  assert.equal(progress([conflict]).summary.stop, 'conflict');
  const conditional = { ...competing, when: { ...competing.when, inspection: true } };
  const [undecided] = compareUseChecks({ occurrences: [{ occurrence, fields,
    after: read(input, approved, { rows: [conditional] }) }] });
  assert.equal(undecided.observation, 'incomplete');
  assert.equal(progress([undecided]).items[0].outcome, 'unknown');
});

test('actual or replayed contract reads preserve exact values and distinguish absence from not observed', () => {
  const expected = { id: 'before', version: 'old', location: 'response.lamp', point, eventAt,
    input: { eligible: true }, refs: ['contract.lending'], coverage: 'complete',
    projection: { slot: 'returns', state: 'present', value: false } };
  const observed = { ...expected, id: 'after', version: 'new', receipt: 'receipt.lamp' };
  const [missing, different, present, notObserved, wrongUse, missingReceipt, wrongSlot, missingUnknown,
    sameWithoutOldCoverage, sameWithoutNewCoverage] = compareUseChecks({ contracts: [
    { expected, observed: { ...observed, projection: { slot: 'returns', state: 'missing' } }, basis: 'actual' },
    { expected, observed: { ...observed, projection: { ...observed.projection, value: 'false' } }, basis: 'replay' },
    { expected, observed, basis: 'actual' },
    { expected, basis: 'actual' },
    { expected, observed: { ...observed, point: { ...point, use: 'use.audit' } }, basis: 'replay' },
    { expected, observed: { ...observed, receipt: undefined }, basis: 'actual' },
    { expected, observed: { ...observed, projection: { ...observed.projection, slot: 'result' } }, basis: 'replay' },
    { expected, observed: { ...observed, coverage: undefined, projection: { slot: 'returns', state: 'missing' } }, basis: 'actual' },
    { expected: { ...expected, coverage: undefined }, observed, basis: 'actual' },
    { expected, observed: { ...observed, coverage: undefined }, basis: 'replay' },
  ] });
  assert.deepEqual([missing, different, present, notObserved, wrongUse, missingReceipt, wrongSlot].map(item => item.observation),
    ['missing', 'different', 'present', 'unobserved', 'incomplete', 'incomplete', 'incomplete']);
  assert.equal(missingUnknown.observation, 'incomplete');
  assert.deepEqual(missing.refs, ['contract.lending', 'receipt.lamp']);
  assert.match(missing.summary, /returns/);
  assert.equal(different.before.value, false);
  assert.equal(different.after.value, 'false');
  assert.equal(present.outcome, 'supported');
  assert.equal(present.coverage, 'complete');
  assert.equal(present.basis, 'actual');
  for (const item of [sameWithoutOldCoverage, sameWithoutNewCoverage]) {
    assert.equal(item.observation, 'present');
    assert.equal(progress([item]).items[0].outcome, 'unknown');
  }
});
