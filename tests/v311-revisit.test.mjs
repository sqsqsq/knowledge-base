import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const goal = '说明维修单怎样受理和关闭';
const files = {
  'repair.py': "def accept(ticket, bench):\n    if ticket.sealed:\n        return 'RETURNED'\n    bench.take(ticket)\n    return 'OPEN'\n",
};
files['desk.md'] = '# 维修单\n\n维修单由前台登记。\n';
const head = { type: 'BusinessObject', name: '维修单', kind: 'implementation' };
const old = '封存的维修单退回并返回 RETURNED，否则由工位接单并返回 OPEN。';
const accept = '## 受理\n' + old + '\n依据 repair.py#L1-L5\n\n## 登记\n维修单由前台登记。\n依据 desk.md#L1-L3\n';
const later = '# 维修单补充规定\n\n封存的维修单经质检解除后，当日可以再次受理。\n';
const again = f => f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', f.task], goal);

test('material added later reopens a statement whose own lines never changed', () => {
  const f = open(files, goal);
  assert.equal(f.write(head, accept).body.result, 'saved');
  f.put('later.md', later);
  f.put('canteen.md', '# 食堂\n\n周末不供应早餐，节假日另行通知。\n');
  const next = f.call(['build', '--source', 'notes', '--goal-file', '-', '--previous', f.task], goal);
  const hint = next.body.reviewHint;
  assert.equal(hint?.site, 'later.md:3', next.raw);
  assert.match(hint.question, /已有结论在这种情况下仍成立吗/);
  assert.equal(hint.draft, old);
  assert.match(next.note, /later\.md:3/);
  assert.doesNotMatch(JSON.stringify(next.body.useCheck), /canteen/);
});

test('a repetition, an unrelated change or no change at all reopens nothing', () => {
  for (const added of [undefined, ['copy.md', '封存的维修单退回并返回 RETURNED，否则由工位接单并返回 OPEN。\n'], ['canteen.md', '周末不供应早餐，节假日另行通知。\n']]) {
    const f = open(files, goal);
    f.write(head, accept);
    if (added) f.put(...added);
    const next = again(f);
    assert.equal(next.reviewHint, undefined, JSON.stringify(next.reviewHint));
  }
});

test('without the old workspace, formal knowledge alone still meets new material', () => {
  const f = open(files, goal);
  f.write(head, accept);
  f.adopt();
  const g = open({ ...files, 'later.md': later }, goal, { shared: f.knowledge });
  const { useCheck, reviewHint } = g.run(['build', '--source', 'notes', '--goal-file', '-'], goal);
  assert.equal(reviewHint?.site, 'later.md:3', JSON.stringify(useCheck).slice(0, 2000));
  assert.equal(reviewHint.draft, old);
  // It cannot know what is new, so it must not say so.
  assert.doesNotMatch(reviewHint.question, /新增/);
});
