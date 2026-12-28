import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const directory = mkdtempSync(join(tmpdir(), 'kb-use-check-progress-'));
after(() => rmSync(directory, { recursive: true, force: true }));
buildWorkspace(directory);
const fromKit = file => import(pathToFileURL(join(directory, 'kit', file)).href);
const { actualUseCheckItems, advanceUseCheck, predecessorUseCheckQuestions, useCheckPage } =
  await fromKit('app/production/use-check.mjs');
const { compareUseChecks } = await fromKit('app/production/use-check-comparison.mjs');

const binding = { workspace: 'W', task: 'next', scope: 'principal-and-visible-grants',
  subject: { kind: 'candidate' }, revision: 'view-1' };
const frame = { binding, at: 'at-1', input: 'meaning-1', remaining: 0, items: [] };
const point = { controls: 'arrival', event: '领取', stage: 'record', use: 'desk' };
const checked = (id, fields = {}) => ({
  id, kind: 'readback', basis: 'author_check', observation: 'present', support: 'computed',
  summary: '读到同版事实', refs: ['k1/' + id], point, coverage: 'complete', outcome: 'supported', ...fields,
});

test('empty, merely answered and ungrounded outcomes leave work unknown', () => {
  const empty = advanceUseCheck(frame);
  assert.equal(empty.summary.stop, 'limited');
  assert.equal(empty.summary.coverage, 'unknown');
  assert.equal(empty.summary.counts.observed, 0);
  assert.equal(empty.summary.counts.unresolved, 1);

  const result = advanceUseCheck({ ...frame, items: [
    checked('known-neighbor'),
    checked('unproved-support', { refs: [] }),
    checked('unproved-exclusion', { outcome: 'excluded', coverage: 'limited' }),
    checked('only-first-answer', { outcome: 'supported', support: 'unknown' }),
  ] });
  assert.equal(result.summary.stop, 'limited');
  assert.equal(result.summary.counts.unresolved, 3);
  assert.deepEqual(Object.fromEntries(result.items.map(item => [item.id, item.outcome])), {
    'known-neighbor': 'supported', 'unproved-support': 'unknown', 'unproved-exclusion': 'unknown', 'only-first-answer': 'unknown',
  });
  const scoped = advanceUseCheck({ ...frame, items: [checked('scoped-exclusion', { outcome: 'excluded' }), checked('kept')] });
  assert.equal(scoped.summary.stop, 'complete');
  const incompleteScope = advanceUseCheck({ ...frame, coverage: 'limited', items: [checked('kept')] });
  assert.equal(incompleteScope.summary.stop, 'limited');
  assert.equal(incompleteScope.items[0].outcome, 'supported');
});

test('an author suggestion resolves only that action, and new real inputs reopen it', () => {
  const investigate = { id: 'read-path', kind: 'agent', reason: '核实际槽位' };
  const facts = [checked('read-path', { support: 'unknown', outcome: 'unknown' }), checked('neighbor')];
  const options = { ...frame, items: facts, actions: [investigate], capabilities: ['agent'],
    equivalences: { 'read-path': 'use/v1', neighbor: 'same-verified-neighbor' } };
  const before = advanceUseCheck(options);
  assert.equal(before.summary.stop, 'actionable');
  const notes = [{ id: 'read-path', judgment: 'keep', reason: '还未见到实际材料', refs: ['k1/read-path'] }];
  const answered = advanceUseCheck({ ...options, previous: before, notes });
  assert.equal(answered.summary.stop, 'limited');
  assert.equal(answered.summary.counts.unresolved, 1);
  assert.deepEqual(answered.checkpoint.events.map(event => event.reply.kind), ['suggestion']);
  assert.equal(answered.summary.items.find(item => item.id === 'use-check:notes').after.notes[0].status, 'suggestion');
  const secondNote = advanceUseCheck({ ...options, previous: answered,
    notes: [{ ...notes[0], judgment: 'defer' }] });
  assert.equal(secondNote.summary.stop, 'limited');
  assert.equal(secondNote.summary.counts.observed, before.summary.counts.observed);
  assert.equal(secondNote.summary.items.find(item => item.id === 'use-check:notes').after.notes[0].reason, '同一动作已收过说明');
  const paraphrase = advanceUseCheck({ ...options, previous: answered,
    items: [checked('read-path', { ...facts[0], summary: '换一种说法' })] });
  assert.equal(paraphrase.summary.stop, 'limited');
  assert.equal(paraphrase.checkpoint.events.length, 1);
  const later = advanceUseCheck({ ...options, at: 'at-new-evidence', input: 'observed-consumer-v2',
    previous: paraphrase, notes, items: [checked('read-path', { ...facts[0], input: { eligible: false } })],
    equivalences: { ...options.equivalences, 'read-path': 'use/v2' } });
  assert.equal(later.summary.stop, 'actionable');
  assert.deepEqual(later.summary.next[0].items, ['read-path']);
  assert.equal(later.checkpoint.events.length, 0);
  assert.equal(later.summary.items.find(item => item.id === 'use-check:notes').after.notes[0].reason, '复核输入已变化');
  assert.equal(later.items.find(item => item.id === 'neighbor').outcome, 'supported');
});

test('real continuation keeps same-input facts and details page separately across all 48 uses', () => {
  const observations = Array.from({ length: 48 }, (_, index) => {
    const use = index < 40 ? 'desk' : 'gate';
    return checked(use + ':' + String(index % 40).padStart(2, '0'), { point: { ...point, use },
      refs: ['k1/origin-' + index % 40], before: { eligible: 'false' }, after: { eligible: false },
      observation: index < 32 ? 'different' : 'present', outcome: index < 32 ? 'unknown' : 'supported',
    });
  });
  const first = advanceUseCheck({ ...frame, items: observations.slice(0, 25), remaining: 23, sourceCursor: 'ref-page-2' });
  assert.equal(first.summary.stop, 'actionable');
  assert.equal(first.summary.counts.remaining, 23);
  assert.ok(first.summary.nextCursor);
  const options = { section: '/items', pageSize: 20 };
  const detail = useCheckPage(binding, first, options);
  assert.equal(detail.review.records.length, 20);
  assert.throws(() => advanceUseCheck({ ...frame, previous: first, cursor: detail.review.nextCursor }), { result: 'stale_input' });
  const full = advanceUseCheck({ ...frame, previous: first, cursor: first.summary.nextCursor, items: observations.slice(25) });
  assert.equal(full.summary.stop, 'limited');
  assert.equal(full.summary.counts.observed, 48);
  assert.equal(full.summary.counts.compared, 48);
  assert.equal(new Set(full.items.flatMap(item => item.refs)).size, 40);
  assert.ok(full.summary.items.length < full.items.length);
  assert.equal(full.summary.items[0].observation, 'different');
  assert.throws(() => useCheckPage(binding, full, { ...options, cursor: detail.review.nextCursor }), { result: 'stale_input' });
  assert.throws(() => useCheckPage(binding, full, { ...options, cursor: first.summary.nextCursor }), { result: 'invalid_arguments' });
  const pages = [];
  let cursor;
  do {
    const { review } = useCheckPage(binding, full, { ...options, cursor });
    pages.push(review.records);
    cursor = review.nextCursor;
  } while (cursor);
  assert.deepEqual(pages.map(rows => rows.length), [20, 20, 8]);
  assert.equal(new Set(pages.flat().map(row => row.value.id)).size, 48);
  assert.throws(() => useCheckPage({ ...binding, scope: 'other-grant' }, full, options), { result: 'out_of_scope' });
});

test('every emitted action can reach its actual item, even after the short list is full', () => {
  const items = Array.from({ length: 8 }, (_, i) => checked('observed-' + i, {
    kind: 'source', observation: 'incomplete', coverage: 'limited',
    position: { source: 'authorized', snapshot: 'fixed', path: 'original.txt', lines: (i + 1) + '-' + (i + 1) },
  }));
  const actions = items.map(item => ({ id: item.id, kind: 'agent', reason: '核对原位。' }));
  const run = advanceUseCheck({ ...frame, items, actions, capabilities: ['agent'], coverage: 'limited' });
  const short = new Set(run.summary.items.map(item => item.id));
  const follow = run.summary.next.flatMap(action => action.locate ?? []);
  assert.ok(follow.length, 'exercise action targets outside the short list');
  for (const id of run.summary.next.flatMap(action => action.items)) {
    if (short.has(id)) continue;
    const locate = follow.find(row => row.id === id);
    assert.ok(locate, id);
    const { review } = useCheckPage(binding, run, { section: locate.section, cursor: locate.cursor });
    assert.equal(review.records.find(record => record.key === 'id')?.value, id);
  }
  const former = follow[0];
  const moved = { ...run, items: run.items.slice().reverse() };
  assert.throws(() => useCheckPage(binding, moved, { section: former.section, cursor: former.cursor }), { result: 'stale_input' });
});

test('a narrowed grant hides earlier facts and rejects their computation cursor', () => {
  const publicFact = checked('neighbor');
  const old = advanceUseCheck({ ...frame, items: [publicFact, checked('private')], remaining: 2, sourceCursor: 'continue' });
  const newBinding = { ...binding, scope: 'narrower-grant' };
  const current = advanceUseCheck({ ...frame, binding: newBinding, items: [publicFact], previous: old });
  assert.deepEqual(current.items.map(item => item.id), ['neighbor']);
  assert.throws(() => advanceUseCheck({ ...frame, binding: newBinding, previous: old, cursor: old.summary.nextCursor }),
    { result: 'stale_input' });
  const removed = advanceUseCheck({ ...frame, previous: old, items: [checked('private', { coverage: 'denied' })] });
  assert.deepEqual(removed.items.map(item => item.id), ['neighbor']);
  assert.equal(removed.summary.stop, 'limited');
  const denied = advanceUseCheck({ ...frame, coverage: 'denied', previous: old, items: old.items });
  assert.deepEqual(denied, { summary: { v: 'kb.use-check/1', stop: 'limited', coverage: 'denied', more: false }, items: [] });
});

test('actual feedback keeps the recorded version, and predecessor import only transfers applicable questions', () => {
  const oldRead = { id: 'registered-use', version: 'old-view', point, input: { eligible: false },
    location: '/output/returns', projection: { slot: 'returns', state: 'missing' }, coverage: 'complete' };
  const granted = { ...oldRead, receipt: 'receipt-registered-in-current-grant' };
  assert.deepEqual(actualUseCheckItems(binding, [oldRead, { ...granted, coverage: 'denied' }]), []);
  const [fact] = actualUseCheckItems(binding, [granted]);
  assert.equal(fact.basis, 'actual');
  assert.equal(fact.observation, 'missing');
  assert.equal(fact.after.version, 'old-view');
  assert.deepEqual(fact.input, { eligible: false });
  assert.equal(advanceUseCheck({ ...frame, items: [fact] }).summary.stop, 'limited');

  const source = { workspace: binding.workspace, task: 'trusted-previous', questions: [
    { id: 'same-method', question: '原题', role: '使用者', purpose: 'impact', inputs: { eligible: false }, answer: '旧答' },
    { id: 'withdrawn', question: '当前不再获准', role: '使用者', purpose: 'explain' },
  ] };
  assert.deepEqual(predecessorUseCheckQuestions(binding, undefined, source, () => true), []);
  assert.deepEqual(predecessorUseCheckQuestions({ ...binding, workspace: 'new-W' }, source.task, source, () => true), []);
  assert.deepEqual(predecessorUseCheckQuestions(binding, source.task, source, q => q.id !== 'withdrawn'), [
    { id: 'same-method', question: '原题', role: '使用者', purpose: 'impact', inputs: { eligible: false } },
  ]);
});

test('the short summary keeps both located source witnesses plus the read failure, right neighbor and first question', () => {
  const witness = (id, lines, value) => ({
    id, kind: 'source', basis: 'source', observation: 'different', support: 'computed', coverage: 'limited',
    summary: '静态出口返回相同值，动作有差异', refs: ['witness-' + id],
    position: { source: 'office', snapshot: 'fixed', path: 'storage.mjs', lines },
    after: { returns: 'HELD', effects: { writes: [{ owner: 'box.flag', value }] }, original: '原文'.repeat(8000) },
  });
  const failure = checked('missing-slot', { kind: 'contract', observation: 'missing',
    point: { ...point, use: 'shelf' }, before: { slot: 'returns', value: 'HELD' }, after: { state: 'missing' } });
  const neighbor = checked('neighbor', { point: { ...point, use: 'desk' }, after: { returns: 'HELD' } });
  const natural = checked('natural', { point: undefined, questionId: 'original-question', outcome: 'unknown',
    refs: ['k1/original'], after: { route: 'natural', status: 'partial', gaps: ['缺少定值'] } });
  const diagnostic = checked('first-sorted-diagnostic', { point: undefined, questionId: 'diagnostic-question',
    outcome: 'unknown', refs: ['k1/diagnostic'], after: { route: 'diagnostic', status: 'ok' } });
  const unrelated = Array.from({ length: 28 }, (_, i) => checked('other-' + i, {
    point: { ...point, use: 'other-' + i }, observation: 'incomplete', outcome: 'unknown',
  }));
  const result = advanceUseCheck({ ...frame, items: [
    witness('exit-shelf', '3-5', 'shelf'), witness('exit-dispatch', '7-9', 'dispatch'),
    ...unrelated, neighbor, natural, diagnostic, failure,
  ] });
  const short = result.summary.items;
  assert.equal(short[0].id, 'missing-slot');
  assert.deepEqual(short[0].before, { slot: 'returns', value: 'HELD' });
  assert.deepEqual(short[0].after, { state: 'missing' });
  assert.deepEqual(short.filter(item => item.kind === 'source').map(item =>
    [item.position.path, item.position.lines, item.after.returns, item.after.effects.writes[0].value]), [
    ['storage.mjs', '7-9', 'HELD', 'dispatch'], ['storage.mjs', '3-5', 'HELD', 'shelf'],
  ]);
  assert.deepEqual(short.find(item => item.id === 'neighbor').refs, ['k1/neighbor']);
  assert.equal(short.find(item => item.id === 'neighbor').point.use, 'desk');
  const original = short.find(item => item.questionId === 'original-question');
  assert.deepEqual(original.refs, ['k1/original']);
  assert.deepEqual(original.after.gaps, ['缺少定值']);
  assert.ok(Buffer.byteLength(JSON.stringify(short)) < 24 * 1024);
  assert.equal(result.items.length, 34);
});

test('only actual comparable evidence counts, and a supported hit can keep its original judgment', () => {
  const [unread] = compareUseChecks({ occurrences: [{
    occurrence: { ref: 'ev.real-input', memberRef: 'rule.shelf/receipt', role: 'positive', point,
      position: { source: 'office', path: 'receipts.jsonl', snapshot: 'sealed', lines: '1-1' },
      actual: { eligible: false, initial: 'READY' } },
    fields: { eligible: 'eligible', state: 'initial' },
  }] });
  assert.equal(unread.observation, 'unobserved');
  assert.equal(unread.before.state, 'unobserved');
  assert.equal(unread.after.state, 'unobserved');
  const insufficient = checked('no-evidence', { refs: [], before: { state: 'hit' }, after: { state: 'hit' } });
  const hit = checked('confirmed-hit', { before: { state: 'hit' }, after: { state: 'hit' } });
  const different = checked('positive-source-excluded', { outcome: 'unknown', observation: 'different',
    before: { state: 'hit' }, after: { state: 'excluded', different: ['eligible'] } });
  const first = advanceUseCheck({ ...frame, items: [unread, insufficient, hit, different, hit],
    compared: [unread.id, 'no-evidence'] });
  assert.equal(first.summary.counts.compared, 2);
  assert.deepEqual(first.items.filter(item => item.outcome === 'supported').map(item => item.id), ['confirmed-hit']);
  assert.equal(first.summary.counts.unresolved, 3);
  const continued = advanceUseCheck({ ...frame, previous: first, items: [
    checked('confirmed-hit', { observation: 'incomplete', support: 'unknown', coverage: 'limited',
      before: { state: 'unobserved' }, after: { state: 'unobserved' } }),
    different,
  ] });
  assert.equal(continued.summary.counts.compared, 1);
});

test('each kind of pending work advances on its own and leaves no pending judgment after the last batch', () => {
  const question = id => ({ id, question: '核原用法', role: '作者', purpose: 'impact' });
  const feedback = (pending, nextCursor) => ({ version: 'installation-1', pending, nextCursor,
    seenCursors: nextCursor ? [nextCursor] : [] });
  const kinds = [
    ['sourceCursor', 'file-1', 'file-2'],
    ['pendingQuestions', [question('q1')], [question('q2')]],
    ['pendingSources', ['view/evidence.1'], ['view/evidence.2']],
    ['feedback', feedback([{ id: 'single-file-receipt-1', stamp: 'before' }]),
      feedback([{ id: 'single-file-receipt-2', stamp: 'after' }])],
    ['feedback', feedback([], 'provider-page-2'), feedback([], 'provider-page-3')],
  ];
  for (const [kind, firstQueue, secondQueue] of kinds) {
    const first = advanceUseCheck({ ...frame, remaining: 1, items: [checked('known')], [kind]: firstQueue });
    const firstCursor = first.summary.nextCursor;
    assert.ok(firstCursor, 'expected a cursor for ' + kind);
    assert.equal(first.summary.stop, 'actionable');
    assert.equal(first.summary.counts.unresolved, 1);
    assert.deepEqual(first[kind], firstQueue);
    const second = advanceUseCheck({ ...frame, items: [], remaining: 1,
      previous: first, cursor: firstCursor, [kind]: secondQueue });
    const secondCursor = second.summary.nextCursor;
    assert.ok(secondCursor);
    assert.notEqual(firstCursor, secondCursor, 'changing the remaining work must change the cursor for ' + kind);
    assert.throws(() => advanceUseCheck({ ...frame, previous: second, cursor: firstCursor }), { result: 'stale_input' });
    const complete = advanceUseCheck({ ...frame, previous: second, cursor: secondCursor });
    assert.equal(complete.summary.nextCursor, undefined);
    assert.equal(complete.summary.stop, 'complete');
    assert.equal(complete.summary.counts.remaining, 0);
    assert.equal(complete.summary.counts.unresolved, 0);
    assert.deepEqual(complete.items.map(item => item.id), ['known']);
    assert.deepEqual(complete.summary.next, []);
  }
});

test('a continuation that reads no pending work does not issue its old cursor again', () => {
  const pending = { pendingSources: ['view/evidence.1'], remaining: 1 };
  const first = advanceUseCheck({ ...frame, ...pending, items: [checked('known')] });
  const next = advanceUseCheck({ ...frame, ...pending, previous: first, cursor: first.summary.nextCursor });
  assert.equal(next.summary.nextCursor, undefined);
  assert.equal(next.summary.stop, 'limited');
  assert.deepEqual(next.summary.next, []);
  assert.equal(next.summary.counts.remaining, 1);
  assert.deepEqual(next.pendingSources, pending.pendingSources);
});
