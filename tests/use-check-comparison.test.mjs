import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { compile } from '../scripts/build.mjs';
import { release } from '../scripts/release.mjs';

const kit = mkdtempSync(join(tmpdir(), 'kb-use-comparison-'));
after(() => rmSync(kit, { recursive: true, force: true }));
const target = { edition: 'standard', role: 'workspace' };
compile(kit, target, { ...release(target, 'build'), version: '0.4.0' });
const moduleAt = path => import(pathToFileURL(join(kit, 'kit', path)).href);
const { compareDelivery, compareUseChecks, useCheckInputFields, useCheckOccurrenceInputs } = await moduleAt('app/production/use-check-comparison.mjs');
const { assessment } = await moduleAt('app/consumption/assessment.mjs');
const { ruleInput } = await moduleAt('knowledge/projection/clauses.mjs');
const { candidateView } = await moduleAt('adapters/providers/candidate.mjs');
const { readerV2 } = await moduleAt('access/reading.mjs');
const { readTrialQuestion } = await moduleAt('api/try-read.mjs');
const { authorizedScopeGap } = await moduleAt('ports/reading.mjs');
const { advanceUseCheck } = await moduleAt('app/production/use-check.mjs');
const { deliveryView, previousDeliveryView } = await moduleAt('app/production/delivery-view.mjs');
const { compareHandoff } = await moduleAt('app/production/handoff-comparison.mjs');

test('delivery compares the actual stage, with explicit replacement and unit, threshold, and use differences', () => {
  const old = { id: 'rule/old', record: 'rule', ref: 'old/rule/old', text: 'Round to the specified precision',
    fields: { controls: 'instrument', use: ['measurement'], when: { limit: { lte: 5 } }, unit: 'mm', effect: { result: 'recorded' } } };
  const neighbor = { id: 'rule/check', record: 'rule', ref: 'old/rule/check', text: 'Inspect the lamp before returning it',
    fields: { controls: 'lamp', use: ['inspection'], effect: { result: 'recorded' } } };
  const revised = { ...old, id: 'rule/new', ref: 'new/rule/new', text: 'Check the quantity', fields: {
    controls: 'instrument', use: ['maintenance'], when: { limit: { lt: 5 } }, effect: { result: 'recorded' },
  } };
  const before = { revision: 'old', complete: true, members: [old, neighbor] };
  const after = { revision: 'new', complete: true, members: [revised, { ...neighbor, ref: 'new/rule/check',
    text: ' Inspect the lamp   before returning it\r\n' }] };
  const [change, ...rest] = compareDelivery(before, after, 'revision', [{ before: old.id, after: revised.id }]);
  assert.deepEqual(rest, []);
  assert.equal(change.before.stage, 'previous_candidate');
  assert.equal(change.after.stage, 'readable');
  assert.deepEqual(change.after.changed, ['unit', 'use', 'when']);
  assert.equal(change.after.textChanged, true);
  assert.deepEqual(change.refs, [old.ref, revised.ref]);
  assert.equal(change.outcome, undefined);

  const [held] = compareDelivery(after, before, 'preparation', [{ before: revised.id, after: old.id }], new Set(['rule']));
  assert.equal(held.basis, 'prepared');
  assert.equal(held.before.stage, 'readable');
  assert.equal(held.after.held, true);
  assert.equal(held.after.text, old.text);
  assert.equal(held.after.textChanged, true);
  assert.equal(held.after.stage, 'prepared');
  assert.deepEqual(compareDelivery(before, before, 'formal-preparation', [], new Set(['rule'])), []);
  const [missing] = compareDelivery(after, { ...before, members: [neighbor] }, 'preparation', [], new Set(['rule']));
  assert.equal(missing.observation, 'missing');
  const [limited] = compareDelivery(after, { ...before, complete: false, members: [neighbor] }, 'preparation', [], new Set(['rule']));
  assert.equal(limited.observation, 'incomplete');

  const [confirmed, unobserved] = compareDelivery({ ...before, complete: false }, after, 'revision',
    [{ before: old.id, after: revised.id }]);
  assert.equal(confirmed.observation, 'different');
  assert.equal(unobserved.observation, 'incomplete');
  assert.equal(unobserved.support, 'unknown');
  assert.equal(unobserved.before.complete, false);
  assert.equal(unobserved.after.complete, true);
});

test('formal replacements keep the established result-slot comparison and separately report changed conditions', () => {
  const original = clause('activate', { returns: 'ON' });
  const proposed = clause('replacement', { result: 'ON' });
  const accepted = [{ before: member, after: 'rule.lamp/replacement' }];
  const [slots] = compareUseChecks({ before: [page(original)], after: [page(proposed)], replacements: accepted });
  assert.deepEqual(slots.after.removed, ['returns']);
  assert.deepEqual(slots.after.added, ['result']);
  const formalEntry = { id: member, ref: 'formal/' + member, text: original.text,
    fields: { effect: original.effect, when: original.when } };
  const current = { id: accepted[0].after, ref: 'current/' + accepted[0].after, text: proposed.text,
    fields: { effect: proposed.effect, when: proposed.when } };
  const prior = { revision: 'formal', complete: true, members: [formalEntry], formalMembers: new Set([member]) };
  const after = { revision: 'current', complete: true, members: [current] };
  assert.deepEqual(compareDelivery(prior, after, 'revision', accepted), []);
  assert.deepEqual(compareDelivery(prior, after, 'formal-preparation', accepted), []);
  const [condition, ...rest] = compareDelivery(prior, { ...after, members: [{ ...current,
    fields: { ...current.fields, when: { ...proposed.when, eligible: false } } }] }, 'revision', accepted);
  assert.deepEqual(rest, []);
  assert.equal(condition.before.stage, 'formal');
  assert.deepEqual(condition.after.changed, ['when']);
  assert.deepEqual(condition.refs, [formalEntry.ref, current.ref]);
});

test('formal delivery reports the matched evidence set independently of text and view references', async t => {
  const formal = 'a'.repeat(40);
  const oldView = 'b'.repeat(64);
  const newView = 'c'.repeat(64);
  const id = 'cap.bundle/carrier';
  const renamed = 'cap.bundle/current-carrier';
  const record = 'cap.bundle';
  const text = 'Leave the signed sleeve at the receiving shelf.';
  const rewritten = 'Leave the numbered sleeve at the receiving shelf.';
  const refs = (revision, identifiers) => identifiers.map(name => ({ ref: `${revision}/evidence.${name}` }));
  const originals = refs(oldView, ['signed', 'shelf']);
  const newProof = refs(newView, ['numbered', 'shelf']);
  const sameProof = refs(newView, ['shelf', 'signed', 'shelf']);
  const old = { id, record, ref: `${oldView}/${id}`, text, evidence: originals };
  const neighbor = { ...old, id: 'cap.bundle/neighbor', ref: `${oldView}/cap.bundle/neighbor`, text: 'Mark the outside flap.' };
  const before = previousDeliveryView({ revision: oldView, complete: true, members: [old, neighbor] },
    { changed: new Set() }, { changed: new Set([record]) }, formal);
  const after = (description, evidence, complete = true) => ({ revision: newView, complete,
    members: [{ ...old, id: renamed, ref: `${newView}/${renamed}`, text: description, evidence },
      { ...neighbor, ref: `${newView}/${neighbor.id}`, evidence: sameProof }] });
  const accepted = [{ before: id, after: renamed }];

  for (const [name, description, evidence, expected] of [
    ['both changed', rewritten, newProof, { textChanged: true, evidenceChanged: true }],
    ['only evidence changed', text, newProof, { textChanged: false, evidenceChanged: true }],
    ['only text changed', rewritten, sameProof, { textChanged: true, evidenceChanged: false }],
    ['only reference encoding changed', text, sameProof, undefined],
    ['only whitespace changed', '  Leave the signed sleeve\r\n at the receiving shelf.  ', sameProof, undefined],
  ]) {
    await t.test(name, () => {
      for (const [transition, stage] of [['revision', 'readable'], ['formal-preparation', 'prepared']]) {
        const items = compareDelivery(before, after(description, evidence), transition, accepted);
        if (!expected) {
          assert.deepEqual(items, []);
          continue;
        }
        assert.equal(items.length, 1);
        const [change] = items;
        assert.equal(change.before.stage, 'formal');
        assert.equal(change.after.stage, stage);
        assert.equal(change.observation, 'different');
        assert.equal(change.before.text, text);
        assert.equal(change.after.text, description);
        assert.deepEqual(change.before.evidence, originals);
        assert.deepEqual(change.after.evidence, evidence);
        assert.deepEqual(change.after.changed, transition === 'revision' ? [] : undefined);
        assert.equal(change.after.textChanged, expected.textChanged);
        assert.equal(change.after.evidenceChanged, expected.evidenceChanged);
        assert.equal(change.support, expected.evidenceChanged ? 'computed' : 'literal');
        assert.equal(change.outcome, undefined);
      }
    });
  }

  const [changedText, scope] = compareDelivery(before, after(rewritten, undefined, false), 'revision', accepted);
  assert.equal(changedText.after.evidenceChanged, false);
  assert.equal(scope.observation, 'incomplete');
  assert.equal(scope.coverage, 'limited');
});

test('projected limitations and their evidence reach only the applicable clause and affect both delivery comparisons', () => {
  const source = { id: ref, type: 'Evidence', name: '登记原件', evidence: [] };
  const record = page({ ...clause('activate', { returns: 'ON' }), applies_to: [point.use] },
    { ...clause('inspect', { returns: 'READ' }, { inspection: true }), applies_to: ['use.audit'] }).record;
  const context = text => ({ ...record, unknown: text ? [{ id: 'limit', text, affects: [member], evidence: [ref] }] : [] });
  const makeView = (record, revision, grant) => {
    const all = [source, { id: point.controls, type: 'Capability', name: '台灯', evidence: [] },
      { id: point.use, type: 'Scenario', name: '借出', evidence: [] },
      { id: 'use.audit', type: 'Scenario', name: '核对', evidence: [] }, record];
    const contents = { task: { task: 'lamp', workspace: 'demo', guide: 'fixture' }, contentRevision: revision,
      pages: all.map(record => ({ record, path: record.id + '.md' })), byId: new Map(all.map(row => [row.id, row])),
      owner: id => id.split('/')[0], blocked: new Set(), withheld: new Set(), changed: new Set([record.id]), affected: new Map(),
      evidence: new Map([[ref, { id: ref, path: 'manual.txt', lines: '2-2', version: 'fixed', digest: 'proof' }]]) };
    const view = candidateView(contents, grant);
    return deliveryView(contents, view.revision, view.projectedMembers());
  };
  const left = makeView(context('逾期异常未核'), 'left');
  const right = makeView(context('逾期前一天未核'), 'right');
  const affected = left.members.find(row => row.id === member);
  assert.deepEqual(affected.fields.unknown, [{ id: 'limit', text: '逾期异常未核', affects: [member], evidence: [ref] }]);
  assert.ok(affected.evidence.some(item => item.ref.endsWith('/' + ref)));
  assert.equal(left.members.find(row => row.id === other).fields.unknown, undefined);
  const changes = compareDelivery(left, right, 'revision');
  assert.deepEqual(changes.map(item => item.after.changed), [['unknown']]);
  const same = compareHandoff({ ...left, space: 'current' }, left, 'current').find(row => row.ref === affected.ref);
  assert.equal(same.state, 'same_content');
  const cross = compareHandoff(left, right, 'current').find(row => row.ref === affected.ref);
  assert.notEqual(cross.state, 'same_content');
  assert.ok(cross.candidates.some(candidate => candidate.changed.includes('unknown')));
  const hidden = makeView(context('逾期异常未核'), 'restricted', { actor: 'anonymous', scope: 'limited',
    disclose: item => item.record !== ref });
  assert.ok(!JSON.stringify(hidden).includes('逾期异常未核'));
});

test('an original becoming readable in the real candidate projection does not establish a change of evidence', () => {
  const e1 = { id: 'evidence.old', name: 'Referenced original', type: 'Evidence', evidence: [] };
  const e2 = { id: 'evidence.new', name: 'Known original', type: 'Evidence', evidence: [] };
  const text = 'Hold the document until the ledger has been checked.';
  const id = 'object.intake/receipt';
  const project = (revision, records, evidence, description = text, { grant, controls, contextual } = {}) => {
    const record = { id: 'object.intake', name: 'Document intake', type: 'Capability', evidence: [], controls,
      unknown: contextual ? [{ id: 'outstanding', text: 'Confirm the offsite ledger.', affects: ['receipt'], evidence: [e1.id] }] : undefined,
      claims: [{ id: 'receipt', text: description, scope: 'intake', kind: 'observation', evidence }] };
    const all = [...records, record];
    const contents = { task: { task: 'intake', workspace: 'demo', guide: 'fixture' }, contentRevision: revision,
      pages: all.map(record => ({ record, path: record.id + '.md' })), byId: new Map(all.map(row => [row.id, row])),
      owner: id => id.split('/')[0], blocked: new Set(), withheld: new Set(), changed: new Set(), affected: new Map(), evidence: new Map() };
    const view = candidateView(contents, grant);
    return deliveryView(contents, view.revision, view.projectedMembers());
  };
  const incomplete = project('old', [e2], [e1.id, e2.id]);
  const formal = { ...incomplete, formalMembers: new Set([id]) };
  const recovered = project('new', [e1, e2], [e1.id, e2.id]);
  assert.equal(formal.members.find(row => row.id === id).evidence.length, 1);
  const before = recovered.members.find(row => row.id === id);
  assert.equal(before.evidence.length, 2);
  const [unknown] = compareDelivery(formal, recovered, 'revision');
  assert.equal(unknown?.observation, 'incomplete');
  assert.equal(unknown?.coverage, 'limited');
  assert.equal(unknown?.after?.evidenceChanged, undefined);
  const [changedText] = compareDelivery(formal, project('new-wording', [e1, e2], [e1.id, e2.id], 'Check the ledger first.'), 'revision');
  assert.equal(changedText?.after?.textChanged, true);
  assert.equal(changedText?.after?.evidenceChanged, undefined);
  assert.deepEqual(compareDelivery(recovered, project('another-view', [e1, e2], [e2.id, e1.id, e1.id]), 'revision'), []);
  const [changedEvidence] = compareDelivery({ ...recovered, formalMembers: new Set([id]) }, project('replacement', [e2], [e2.id]), 'revision');
  assert.equal(changedEvidence.after.textChanged, false);
  assert.equal(changedEvidence.after.evidenceChanged, true);

  const context = { contextual: true };
  const [unknownContext] = compareDelivery(project('missing-context', [e2], [e2.id], text, context),
    project('visible-context', [e1, e2], [e2.id], text, context), 'revision');
  assert.equal(unknownContext.observation, 'incomplete');
  assert.deepEqual(unknownContext.after.changed, []);

  const unresolvedUse = { controls: 'object.unresolved' };
  const [visibleProofChange] = compareDelivery(project('other-limit', [e1], [e1.id], text, unresolvedUse),
    project('other-limit-changed', [e2], [e2.id], text, unresolvedUse), 'revision');
  assert.equal(visibleProofChange.after.evidenceChanged, true);

  const grant = { actor: 'desk', scope: 'no-first-original', disclose: row => row.record !== e1.id };
  const hidden = project('restricted', [e1, e2], [e1.id, e2.id], text, { grant });
  assert.ok(!hidden.members.some(row => row.id === id));
  const [partialScope] = compareDelivery(formal, hidden, 'revision');
  assert.equal(partialScope.kind, 'task');
  assert.equal(partialScope.coverage, 'limited');
  assert.ok(!JSON.stringify(partialScope).includes(e1.id));
});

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
