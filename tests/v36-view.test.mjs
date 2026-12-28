import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const workspace = mkdtempSync(join(tmpdir(), 'kb-v36-view-'));
after(() => rmSync(workspace, { recursive: true, force: true }));
buildWorkspace(workspace);
const { advanceUseCheck, presentUseCheck, useCheckPage } =
  await import(pathToFileURL(join(workspace, 'kit/app/production/use-check.mjs')).href);

const binding = { workspace: 'W', task: 'task', scope: 'current-grant', subject: { kind: 'candidate' }, revision: 'actual-view' };
const frame = { binding, at: 'observed', input: 'fixed-input', coverage: 'limited', capabilities: ['read', 'agent'] };
const change = { id: '00-change', kind: 'contract', basis: 'actual', observation: 'different', support: 'literal',
  summary: '实收条款遗漏了暂停条件。', refs: ['copy/receipt'], coverage: 'complete',
  before: { text: '暂停时推迟交付。'.repeat(90) }, after: { text: '交付前核对标签。' } };

function source(id, direction, original) {
  const sites = ['已取得的使用点', '已取得的对照片段', '条件', '后继'].map((role, index) => ({
    source: 'fixed-material', snapshot: 'same-snapshot', version: 'same-version',
    path: `${id}-${index}.txt`, lines: '2-3', role,
  }));
  return { id, kind: 'source', basis: 'source', observation: 'present', support: 'computed', coverage: 'limited',
    summary: `核对${original}影响的条件。`, refs: [], position: sites[0],
    probe: { direction, sites, reason: original, distinction: `复读${original}在不同输入下的结果。`, limitations: ['固定原件的静态线索。'] },
    after: { excerpts: sites.map(({ role }) => ({ role, original: `${original}\n${'按实际状态登记。'.repeat(62)}` })) } };
}

const primary = source('z-chooser', 'input', '预约名单的取值');
const alternatives = [source('b-effect', 'effect', '替班动作的结果'), source('c-output', 'alternative', '备用出口的产出'),
  source('d-consumer', 'caller', '标签的另一个使用者')];
const propose = fact => ({ id: fact.id, kind: 'agent', reason: fact.probe?.distinction ?? fact.summary });

function verifyTargets(run, expected) {
  const summary = presentUseCheck(run.summary, true);
  const suggested = summary.next.filter(action => action.kind === 'agent');
  assert.deepEqual(suggested.flatMap(action => action.items).sort(), expected.map(row => row.id).sort());
  for (const item of expected) {
    const action = suggested.find(action => action.items.includes(item.id));
    const locate = action.locate?.find(ref => ref.id === item.id);
    let opened = summary.items.find(row => row.id === item.id);
    if (locate) {
      const { review } = useCheckPage(binding, run, locate);
      opened = Object.fromEntries(review.records.map(row => [row.key, row.value]));
    }
    assert.equal(opened?.id, item.id);
    assert.deepEqual(opened.before, item.before);
    assert.deepEqual(opened.after, item.after);
    assert.deepEqual(opened.probe, item.probe);
  }
  assert.ok(summary.next.length <= 4);
  assert.ok(summary.items.length <= 6);
  assert.ok(Buffer.byteLength(JSON.stringify(summary.items)) <= 24 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 32 * 1024);
  return summary;
}

test('the short reply reaches four obtained directions alongside a real difference and an unfinished batch', () => {
  const pending = source('pending-piece', 'effect', '尚待读取的说明');
  const revoked = { ...source('private-target', 'caller', '已撤回的说明'), coverage: 'denied' };
  const items = [change, primary, ...alternatives, revoked];
  const run = advanceUseCheck({ ...frame, items, actions: [...items, pending].map(propose), remaining: 1,
    pendingProbes: [{ id: pending.id, probe: pending.probe }] });
  assert.ok(Buffer.byteLength(JSON.stringify(run.items)) > 24 * 1024);
  const summary = verifyTargets(run, [change, primary, ...alternatives]);
  assert.equal(summary.items[0].id, change.id);
  assert.equal(summary.items[1].id, primary.id);
  const choices = summary.next.find(action => action.items.includes(alternatives[0].id));
  assert.deepEqual(choices.items, alternatives.map(row => row.id));
  let position = 0;
  for (const { probe: { sites: [, target] } } of alternatives) {
    const path = choices.reason.indexOf(target.path, position);
    assert.ok(path >= position, target.path);
    const lines = choices.reason.indexOf(target.lines, path + target.path.length);
    assert.ok(lines > path, target.lines);
    position = lines + target.lines.length;
  }
  assert.ok(choices.locate?.some(row => !summary.items.some(item => item.id === row.id)));
  assert.equal(summary.counts.compared, 1);
  assert.equal(summary.nextCursor, run.summary.nextCursor);
  assert.ok(summary.next.some(action => action.kind === 'read' && !action.items.length));
  for (const withheld of [pending, revoked]) assert.ok(!JSON.stringify(summary).includes(withheld.id));
  assert.throws(() => useCheckPage({ ...binding, scope: 'different-grant' }, run, { section: '/items' }),
    { result: 'out_of_scope' });

  const quiet = presentUseCheck(run.summary, false);
  assert.deepEqual(quiet.items, summary.items);
  assert.deepEqual(quiet.next.map(action => action.kind), ['read']);
  assert.equal(quiet.nextCursor, summary.nextCursor);
});

test('after a reply to the main lead, a newly obtained representative gets priority and the other leads remain reachable', () => {
  const nextEffect = source('z-next-effect', 'effect', '新取到的回退原件');
  const observed = source('local-consumer', 'caller', '已核的局部用法');
  const local = { ...observed, probe: { ...observed.probe, sites: observed.probe.sites.slice(0, 1) },
    after: { excerpts: observed.after.excerpts.slice(0, 1) } };
  const firstItems = [primary, ...alternatives.slice(0, 2), local];
  const first = advanceUseCheck({ ...frame, items: firstItems, actions: firstItems.map(propose),
    remaining: 1, pendingProbes: [{ id: nextEffect.id, probe: nextEffect.probe }] });
  const second = advanceUseCheck({ ...frame, previous: first, cursor: first.summary.nextCursor, items: [nextEffect],
    actions: [propose(nextEffect)], notes: [{ id: primary.id, judgment: 'keep', reason: '已查原文给出的范围', refs: [] }],
    remaining: 0 });
  const summary = verifyTargets(second, [nextEffect, alternatives[1], local]);
  assert.equal(summary.items[0].id, nextEffect.id);
  assert.ok(summary.next.find(action => action.items.includes(local.id)).reason.includes(local.position.path));
  assert.equal(summary.nextCursor, undefined);
  assert.equal(summary.counts.remaining, 0);
  assert.equal(summary.counts.compared, 0);
  assert.ok(second.items.some(row => row.after?.notes?.some(note => note.id === primary.id && note.status === 'suggestion')));
  assert.ok(second.items.some(row => row.id === alternatives[0].id), 'the retained observation remains readable');
  const oldLocation = first.summary.next.flatMap(action => action.locate ?? []).find(row => row.id === local.id);
  assert.ok(oldLocation);
  assert.throws(() => useCheckPage(binding, second, oldLocation), { result: 'stale_input' });
});

test('returning to a previously obtained same-direction focus uses the requested representative', () => {
  const next = source('a-chooser', 'input', '另一份名单的取值');
  const items = [primary, next];
  let previous;
  for (const focused of [primary, next, primary]) {
    const other = items.find(item => item.id !== focused.id);
    const run = advanceUseCheck({ ...frame, input: focused.id, previous, remaining: 0, items,
      actions: [propose(focused), propose(other)] });
    const summary = verifyTargets(run, [focused]);
    assert.equal(summary.items[0].id, focused.id);
    assert.equal(summary.counts.observed, items.length);
    assert.equal(summary.counts.compared, 0);
    previous = run;
  }
});
