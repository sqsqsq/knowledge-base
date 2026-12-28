import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const directory = mkdtempSync(join(tmpdir(), 'kb-v37-view-'));
after(() => rmSync(directory, { recursive: true, force: true }));
buildWorkspace(directory);
const { actualUseCheckItems, advanceUseCheck, presentUseCheck, useCheckPage } =
  await import(pathToFileURL(join(directory, 'kit/app/production/use-check.mjs')).href);

const binding = { workspace: 'W', task: 'task', scope: 'granted', subject: { kind: 'candidate' }, revision: 'accepted' };
const frame = { binding, at: 'first-check', input: 'same-input', coverage: 'limited', capabilities: ['agent', 'read'] };
const action = item => ({ id: item.id, kind: 'agent', reason: item.probe?.distinction ?? item.summary });

function probe(id, direction, rows) {
  const sites = rows.map(([path, lines, role]) => ({ source: 'fixtures', snapshot: 'fixed', version: 'fixed-version', path, lines, role }));
  return { id, kind: 'source', basis: 'source', observation: 'present', support: 'computed', coverage: 'limited', refs: [],
    position: sites[0], summary: '根据已核的原位区分结果。',
    probe: { direction, reason: '来源对照', distinction: '这两种输入会改变同一动作的取值。', sites,
      limitations: ['只核当前作用域和版本。'] },
    after: { excerpts: rows.map(([, , role, original]) => ({ role, original })) } };
}

const main = probe('z-main', 'effect', [
  ['release.mjs', '7-7', '调用', 'const gate = chooseGate(forms);'],
  ['gate.mjs', '3-3', '实现返回', 'return forms.find(form => form.open && form.staffed);'],
]);
const other = probe('z-batch', 'input', [
  ['collect.mjs', '12-12', '共同使用处', 'submit(ticket, destination, receipt);'],
  ['collect.mjs', '4-4', '控制条件', 'if (station.available && token.valid) {'],
  ['collect.mjs', '5-6', '满足条件的赋值', 'destination = station.box;\nreceipt = token.key;'],
  ['collect.mjs', '8-9', '其它分支的赋值', 'destination = desk.tray;\nreceipt = null;'],
]);
const local = probe('a-local', 'input', [['collect.mjs', '2-2', '局部说明', 'const owner = ticket.owner;']]);
const natural = { id: 'natural', kind: 'readback', basis: 'author_check', observation: 'present', support: 'literal',
  summary: '原问题的实际读回。', refs: ['bundle/original'], questionId: 'first-question',
  after: { route: 'natural', fragments: [{ text: '以本次登记单为准。' }] } };
const difference = { id: 'difference', kind: 'contract', basis: 'actual', observation: 'different', support: 'literal',
  summary: '实收条款遗漏了暂停条件。', refs: ['delivery/receipt'], coverage: 'complete',
  before: { text: '暂停时推迟交付。' }, after: { text: '交付前核对标签。' } };
function witness(id, path, text) {
  return { id, kind: 'source', basis: 'source', observation: 'different', support: 'computed', coverage: 'limited',
    summary: '相同返回值对应不同动作。', refs: [path], position: { source: 'fixtures', path, snapshot: 'fixed', lines: '2-2' },
    after: { returns: 'held', original: text } };
}

function located(run, summary, id) {
  const choice = summary.next.find(row => row.items.includes(id));
  const pin = choice?.locate?.find(row => row.id === id);
  assert.ok(pin, `Open the exact detail for ${id}`);
  const { review } = useCheckPage(binding, run, pin);
  const record = Object.fromEntries(review.records.map(row => [row.key, row.value]));
  assert.equal(record.id, id);
  return record;
}

test('the first short reply preserves both source contrasts and their actual branches alongside the natural answer and differences', () => {
  const witnesses = [witness('dispatch', 'dispatch.mjs', 'forward(ticket);'), witness('save', 'save.mjs', 'store(ticket);')];
  const former = advanceUseCheck({ ...frame, items: [local], actions: [action(local)], remaining: 1, sourceCursor: 'more' });
  const run = advanceUseCheck({ ...frame, previous: former, items: [difference, natural, ...witnesses, main, other],
    actions: [difference, main, other].map(action), remaining: 1, sourceCursor: 'next' });
  const summary = presentUseCheck(run.summary, true);
  const items = new Map(summary.items.map(item => [item.id, item]));
  for (const expected of [difference, main, other, natural, ...witnesses]) assert.ok(items.has(expected.id), expected.id);
  assert.deepEqual(items.get(main.id).after, main.after);
  assert.deepEqual(items.get(other.id).after, other.after);
  assert.deepEqual(items.get(other.id).probe.sites, other.probe.sites);
  assert.ok(!summary.next.flatMap(row => row.items).includes(local.id));
  assert.ok(summary.next.some(row => row.items.includes(other.id)));
  assert.ok(summary.next.some(row => row.kind === 'read') && summary.nextCursor);
  assert.equal(summary.counts.compared, 1);
  assert.ok(summary.next.length <= 4 && summary.items.length <= 6);
  const quiet = presentUseCheck(run.summary, false);
  assert.deepEqual(quiet.items, summary.items);
  assert.deepEqual(quiet.next.map(row => row.kind), ['read']);
  assert.equal(quiet.nextCursor, summary.nextCursor);
});

test('large or incomplete excerpts keep their actual positions and an exact detail without implying a complete expression', () => {
  const large = probe('wide-contract', 'alternative', [
    ['station.mjs', '8-8', '已核生产点', 'submit(ticket, holder);'],
    ['station.mjs', '28-28', '另一次生产', `const holder = pick('${'原件'.repeat(2200)}');`],
    ['station.mjs', '30-30', '下游动作', 'file(ticket, holder);'],
  ]);
  const denied = { ...other, coverage: 'denied' };
  const preview = { ...main, after: { ...main.after, clipped: true } };
  const run = advanceUseCheck({ ...frame, items: [large, preview, denied], actions: [preview, large, denied].map(action), remaining: 0 });
  const summary = presentUseCheck(run.summary, true);
  const retained = summary.items.find(item => item.id === large.id);
  assert.deepEqual(retained.probe.sites, large.probe.sites);
  assert.equal(retained.after.clipped, true);
  assert.deepEqual(retained.after.excerpts.map(row => row.original),
    ['submit(ticket, holder);', undefined, 'file(ticket, holder);']);
  assert.deepEqual(located(run, summary, large.id).after, large.after);
  assert.equal(summary.items.find(item => item.id === main.id).after.clipped, true);
  assert.deepEqual(located(run, summary, main.id).after, preview.after);
  assert.ok(!JSON.stringify(summary).includes(denied.id));
  assert.ok(Buffer.byteLength(JSON.stringify(summary.items)) <= 24 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 32 * 1024);
  assert.throws(() => useCheckPage({ ...binding, scope: 'revoked' }, run, { section: '/items' }), { result: 'out_of_scope' });
});

test('a saturated summary keeps actual use and an actionable description of the other source contrast', () => {
  const [actual] = actualUseCheckItems(binding, [{ id: 'label-delivered', receipt: 'consumer/received',
    version: binding.revision, location: '/received/label', coverage: 'complete',
    projection: { slot: 'label', value: 'checked', state: 'present' } }]);
  assert.equal(actual.outcome, undefined);
  const witnesses = [witness('dispatch', 'dispatch.mjs', 'forward(ticket);'), witness('save', 'save.mjs', 'store(ticket);')];
  const run = advanceUseCheck({ ...frame, items: [difference, natural, actual, ...witnesses, main, other],
    actions: [difference, main, other].map(action), remaining: 0 });
  const summary = presentUseCheck(run.summary, true);
  assert.deepEqual(new Set(summary.items.map(item => item.id)),
    new Set([main, difference, natural, actual, ...witnesses].map(item => item.id)));
  const observed = summary.items.find(item => item.id === actual.id);
  assert.equal(observed.outcome, 'unknown');
  assert.equal(observed.support, actual.support);
  assert.deepEqual(observed.after, actual.after);
  assert.equal(summary.counts.compared, 1);
  const choice = summary.next.find(row => row.items.includes(other.id));
  for (const term of [other.probe.sites[0].role, other.probe.sites[1].role, other.probe.sites[1].path, other.probe.sites[1].lines]) {
    assert.ok(choice.reason.includes(term), term);
  }
  assert.deepEqual(located(run, summary, other.id).after, other.after);
});

test('only an ordinary continuation keeps a complete contrast ahead of a newly acquired same-direction local lead', () => {
  const first = advanceUseCheck({ ...frame, items: [main], actions: [action(main)], remaining: 1, sourceCursor: 'more' });
  const fresh = probe('a-local-effect', 'effect', [['release.mjs', '9-9', '局部后果', 'print(gate.id);']]);
  const continued = advanceUseCheck({ ...frame, previous: first, cursor: first.summary.nextCursor, items: [fresh],
    actions: [action(fresh)], remaining: 0 });
  assert.deepEqual(continued.summary.next.flatMap(row => row.items), [main.id]);
  assert.deepEqual(continued.summary.items[0].probe.sites, main.probe.sites);
  assert.ok(continued.items.some(item => item.id === fresh.id));

  const focus = advanceUseCheck({ ...frame, input: 'explicit-focus', previous: first, items: [fresh, main],
    actions: [action(fresh), action(main)], remaining: 0 });
  assert.deepEqual(focus.summary.next.flatMap(row => row.items), [fresh.id]);

  const distinct = advanceUseCheck({ ...frame, previous: first, cursor: first.summary.nextCursor, items: [local],
    actions: [action(local)], remaining: 0 });
  assert.deepEqual(distinct.summary.next.flatMap(row => row.items), [local.id, main.id]);
});
