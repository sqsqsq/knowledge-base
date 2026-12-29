import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const files = {
  'repair.py': "def accept(ticket, bench):\n    if ticket.sealed:\n        return 'RETURNED'\n    bench.take(ticket)\n    return 'OPEN'\n\n\ndef close(ticket, note):\n    if not note:\n        return 'WAITING'\n    return 'CLOSED'\n",
};
const head = { type: 'BusinessObject', name: '维修单', kind: 'implementation' };
const accept = '## 受理\n封存的维修单退回并返回 RETURNED，否则由工位接单并返回 OPEN。\n依据 repair.py#L1-L5\n';
const working = f => {
  const { review } = f.run(['review', f.task, '--section', '/working', '--page-size', '50']);
  return Object.fromEntries((review.records ?? review.items).map(row => [row.key, row.value]));
};

test('an open question outlives the session, never counts as knowledge, and is rechecked after the sentence changes', () => {
  const f = open(files, '说明维修单怎样受理和关闭');
  const first = f.write(head, accept + '\n## 待核：退回以后谁通知客户\n代码里没有通知动作，值班手册也未取得。\n依据 repair.py#L2-L3\n');
  assert.equal(first.body.result, 'saved', first.raw);
  assert.deepEqual(first.body.carries.map(row => row.status), ['recorded']);
  assert.doesNotMatch(JSON.stringify(f.run(['review', f.task, '--section', '/candidate'])), /谁通知客户/);

  // Another process sees the question with its place, and can tell what it was about.
  const [asked] = working(f).questions;
  assert.match(asked.question, /退回以后谁通知客户\n代码里没有通知动作/);
  assert.deepEqual(asked.basis, ['notes/repair.py:2-3']);
  assert.equal(asked.state, 'open');

  // Beside statements a question is kept only with them, and one that could not be kept is said to be missing.
  const g = open(files, '说明维修单怎样受理和关闭');
  const both = path => '## 受理\n封存的维修单退回。\n依据 ' + path + '#L1-L5\n\n## 待核：谁通知客户\n没有通知动作。\n';
  assert.deepEqual(g.write(head, both('fix.py')).body.carries.map(row => row.status), ['blocked']);
  assert.equal(g.write(head, both('repair.py') + '依据 repair.py#L90-L95\n').body.result, 'partial');
  // A question alone leaves the draft and its version as they were.
  const at = f.at();
  const claim = first.body.items[1].ref;
  const alone = f.call(['write', f.task, '--request-file', '-'], `request: q1\nat: ${at}\nmode: apply\n## wait carry\ntarget: ${claim}\ntext: 封存标记由谁设置\nreason: 决定能否补受理\n`);
  assert.equal(alone.body.result, 'recorded', alone.raw);
  assert.equal(alone.body.useCheck, undefined);
  assert.equal(f.at(), at);
  const again = f.call(['write', f.task, '--request-file', '-'], `request: q1\nat: ${at}\nmode: apply\n## wait carry\ntarget: ${claim}\ntext: 封存标记由谁设置\nreason: 决定能否补受理\n`);
  assert.equal(again.body.replay, true);
  assert.equal(working(f).questions.length, 2);

  const fixed = f.write({ replace: claim, reason: '退回不等于办结' }, '## 受理\n封存的维修单退回并返回 RETURNED，此时尚未办结。其余由工位接单并返回 OPEN。\n依据 repair.py#L1-L5\n');
  assert.equal(fixed.body.result, 'saved', fixed.raw);
  const view = working(f);
  const kept = view.questions.find(row => row.question === '封存标记由谁设置');
  assert.equal(kept.state, 'recheck');
  assert.equal(kept.members[0].state, 'changed');
  assert.match(kept.members[0].text, /尚未办结/);
  assert.equal(view.corrections[0].reason, '退回不等于办结');
  assert.match(view.corrections[0].before, /否则由工位接单/);

  // Two sessions answer the same question. The later one has to look again.
  const next = (request, text) => f.call(['write', f.task, '--request-file', '-'],
    `request: ${request}\nat: ${f.at()}\nmode: apply\n## wait carry\nprior: ${kept.change}\ntext: ${text}\n`);
  assert.equal(next('q2', '封存由质检设置，待核何时解除').body.result, 'recorded');
  const late = next('q3', '封存由前台设置');
  assert.equal(late.body.result, 'blocked');
  assert.equal(late.body.carries[0].status, 'stale_input');
  const open2 = working(f).questions.filter(row => row.issue === kept.issue);
  assert.deepEqual(open2.map(row => row.question), ['封存由质检设置，待核何时解除']);

  // A task that continues this one still sees what was left open, and may close it.
  const before = f.task;
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', before], '说明维修单怎样受理和关闭').task;
  const inherited = working(f);
  assert.deepEqual(inherited.questions.map(row => [row.from, row.state]), [[before, 'recheck'], [before, 'recheck']]);
  assert.equal(inherited.corrections[0].state, 'recheck');
  const last = inherited.questions.find(row => row.issue === kept.issue);
  assert.equal(f.call(['write', f.task, '--request-file', '-'],
    `request: q4\nat: ${f.at()}\nmode: apply\n## wait carry\nprior: ${last.change}\ntext: 解除由工位登记，待核登记时点\n`).body.result, 'recorded');
  assert.deepEqual(working(f).questions.filter(row => row.issue === kept.issue).map(row => row.question), ['解除由工位登记，待核登记时点']);
});

test('a question is not kept when its own group fails or its original is missing', () => {
  const f = open(files, '说明维修单怎样受理和关闭');
  const failed = f.call(['write', f.task, '--request-file', '-'],
    `request: bad\nat: ${f.at()}\nmode: apply\n## one claim\ngroup: g\ntarget: claim-missing\nkind: observation\ntext: 说明\nbasis: repair.py#L1-L5\n## two carry\ngroup: g\ntarget: @one\ntext: 仍需核对\n`);
  assert.equal(failed.body.result, 'blocked', failed.raw);
  assert.equal(failed.body.carries[0].status, 'blocked');
  const lost = f.call(['write', f.task, '--request-file', '-'], `request: lost\nat: ${f.at()}\nmode: apply\n## q carry\ntext: 谁来关闭\nbasis: manual.md#L1-L2\n`);
  assert.equal(lost.body.carries[0].status, 'needs_evidence');
  assert.deepEqual(working(f).questions ?? [], []);
  const preview = f.write({ ...head, mode: 'preview' }, accept + '\n## 待核\n谁来关闭\n');
  assert.equal(preview.body.carries[0].status, 'preview');
  assert.deepEqual(working(f).questions ?? [], []);
});

test('a managed author sees a question only while its judgment is granted, and opens originals only when allowed to read', async () => {
  const f = open(files, '说明维修单怎样受理和关闭', { identity: false });
  const { assembleManagedWorkspace } = await f.load('api/managed-workspace');
  const denied = new Set();
  const raw = async () => ({ status: 'raw', reason: 'inactive' });
  const managed = assembleManagedWorkspace(f.workspace, undefined, { select: raw, recheck: raw }, { conventionWorkspaceV: 1,
    grant: ({ item }, purpose) => denied.has(purpose) || denied.has(item) ? undefined : { actor: 'writer', scope: 'bench' } });
  const at = async () => (await managed.run(['review', f.task, '--summary'])).writeRevision;
  const other = f.run(['review', f.task]).items.find(row => row.item !== f.item).item;
  const claim = (path = 'repair.py#L1-L5') => [
    { id: 'thing', group: 'g', item: other, op: 'object', name: '维修单', type: 'BusinessObject', basis: [path] },
    { id: 'one', group: 'g', item: other, op: 'claim', target: '@thing', kind: 'implementation', scope: '受理', text: '封存的维修单一律退回。', basis: [path] }];
  const write = async (request, intents) => managed.write(f.task, { request, at: await at(), mode: 'apply', intents });

  // Editing rights alone do not open an original, whether it exists or not.
  denied.add('investigate');
  const reasons = [];
  for (const path of ['repair.py#L1-L5', 'nothing.py#L1-L5']) {
    const answer = await write('blind-' + reasons.length, claim(path));
    assert.equal(answer.result, 'blocked', JSON.stringify(answer));
    reasons.push(answer.items[0].reason);
  }
  assert.deepEqual(new Set(reasons).size, 1);
  assert.match(reasons[0], /未获准读取/);
  denied.clear();

  const saved = await write('first', claim());
  assert.equal(saved.result, 'saved', JSON.stringify(saved.items));
  const asked = await write('ask', [{ id: 'two', op: 'carry', target: saved.items[1].ref, text: '退回以后谁通知' }]);
  assert.equal(asked.result, 'recorded', JSON.stringify(asked));
  const seen = async () => JSON.stringify(await managed.run(['review', f.task, '--section', '/working', '--page-size', '50']));
  assert.match(await seen(), /退回以后谁通知.*封存的维修单一律退回|封存的维修单一律退回.*退回以后谁通知/);
  denied.add(other);
  assert.doesNotMatch(await seen(), /封存的维修单一律退回|退回以后谁通知/);
});

test('notes about a source that is no longer registered stay with the earlier task', () => {
  const f = open(files, '说明维修单怎样受理和关闭', { more: { desk: { 'desk.md': '# 前台\n\n退回后由前台致电客户。\n' } } });
  const answer = f.call(['write', f.task, '--request-file', '-'],
    `request: q\nat: ${f.at()}\nmode: apply\n## wait carry\ntext: 致电以后谁登记\nbasis: source(desk)/desk.md#L1-L3\n`);
  assert.equal(answer.body.result, 'recorded', answer.raw);
  const before = f.task;
  const next = (...sources) => { f.task = f.run(['build', ...sources.flatMap(id => ['--source', id]), '--goal-file', '-', '--previous', before], '继续').task; return working(f).questions ?? []; };
  assert.equal(next('notes', 'desk').length, 1);
  assert.deepEqual(next('notes'), []);
});
