import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const files = {
  'desk/loan.py': `def lend(tool, card):
    if card.expired:
        return 'REFUSED'
    tool.holder = card.owner
    return 'LENT'


def give_back(tool, today):
    if today > tool.due:
        return 'LATE'
    return 'RETURNED'
`,
  '说明/借用.md': '# 工具借用\n\n借出时登记持卡人。逾期归还须另行登记。\n',
};
const head = { type: 'BusinessObject', name: '工具借用', kind: 'implementation' };
const lend = '## 借出\n卡片过期时拒绝借出并返回 REFUSED，否则登记持有人并返回 LENT。\n依据 desk/loan.py#L1-L5\n';

test('a prose draft saves judgments with originals that were never read before', () => {
  const f = open(files, '说明工具怎样借出和归还');
  const first = f.write(head, lend + '\n## 归还\n超过应还日期返回 LATE，其余返回 RETURNED。\n依据 desk/loan.py:8-11、说明/借用.md#L3-L3\n');
  assert.equal(first.body.result, 'saved', first.raw);
  assert.deepEqual(first.body.items.map(row => row.status), ['saved', 'saved', 'saved']);
  const [object, one, two] = first.body.items;
  const saved = f.run(['read', f.task, '--result', f.item, '--revision', String(first.body.items[0].revision ?? 1)]);
  assert.match(JSON.stringify(saved), /desk\/loan\.py/);
  assert.match(JSON.stringify(saved), /说明\/借用\.md/);

  // The same words are one request. A lost reply never saves twice.
  const later = f.write({ target: object.ref, kind: 'document' }, '## 登记\n逾期归还须另行登记。\n依据 说明/借用.md#L3-L3\n');
  const replay = f.write({ at: first.body.revision, target: object.ref, kind: 'document' }, '## 登记\n逾期归还须另行登记。\n依据 说明/借用.md#L3-L3\n');
  assert.equal(later.body.result, 'saved', later.raw);
  assert.equal(replay.body.revision, later.body.revision, replay.raw);
  const request = later.body.request ?? later.body.receipt;
  if (request) assert.equal(f.run(['write', f.task, '--recover', request, '--summary']).result, 'saved');

  const fixed = f.write({ replace: two.ref, reason: '补上应还当日' }, '## 归还\n超过应还日期返回 LATE，应还当日仍返回 RETURNED。\n依据 desk/loan.py#L8-L11\n');
  assert.equal(fixed.body.result, 'saved', fixed.raw);
  const page = JSON.stringify(f.run(['review', f.task, '--section', '/candidate']));
  assert.match(page, /应还当日仍返回/);
  assert.doesNotMatch(page, /其余返回 RETURNED/);
  assert.match(page, /卡片过期时拒绝借出/);
  assert.notEqual(one.ref, two.ref);
});

test('a prose draft fails with the line to fix and saves nothing', () => {
  const f = open(files, '说明工具怎样借出和归还');
  const before = f.at();
  const cases = [
    ['## 借出\n卡片过期时拒绝。\n', /第 \d+ 行的「借出」缺少依据行/],
    ['## 借出\n卡片过期时拒绝。\n依据 desk/loan.py\n', /依据/],
    ['## 借出\n卡片过期时拒绝。\n依据 desk/loan.py#L1-L90\n', /行号范围无效/],
    ['## 借出\n卡片过期时拒绝。\n依据 desk/lend.py#L1-L5\n', /没有 desk\/lend\.py/],
    ['## 借出\n卡片过期时拒绝。\n依据 ../W/AGENTS.md#L1-L2\n', /./],
    // A citation that cannot be located never ends up inside the sentence, whatever follows it.
    ['## 借出\n卡片过期时拒绝。\n依据 desk/loan.py\n依据 rules.md#L3\n', /第 \d+ 行的依据无法定位/],
    ['## 借出\n卡片过期时拒绝。\n依据desk/loan.py#L1-L5\n依据 rules.md#L3\n', /第 \d+ 行的依据无法定位/],
    ['## 借出\n卡片过期时拒绝。\n依据 desk/loan.py L1-L5\n依据 rules.md#L3\n', /第 \d+ 行的依据无法定位/],
    // An open code block would swallow every later heading, even below a question that needs no citation.
    [lend + '\n## 待核：谁通知\n```\nnotify()\n\n## 归还\n逾期返回 LATE。\n依据 desk/loan.py#L8-L11\n', /第 \d+ 行打开的代码块没有闭合/],
  ];
  for (const [body, message] of cases) {
    const answer = f.write(head, body);
    assert.notEqual(answer.body.result, 'saved', body);
    assert.match(answer.raw, message);
  }
  assert.match(f.write({ ...head, at: undefined }, lend).raw, /at/);
  assert.equal(f.at(), before);

  assert.equal(f.write({ ...head, mode: 'preview' }, lend).body.result, 'preview');
  assert.equal(f.at(), before);
  assert.equal(f.write(head, lend).body.result, 'saved');
  const twice = f.write(head, '## 归还\n逾期返回 LATE。\n依据 desk/loan.py#L8-L11\n');
  assert.equal(twice.body.items[0].status, 'ambiguous');
  assert.match(twice.body.items[0].reason, /target: /);
});

test('an original changed after the task began is refused, and quoted code is not read as a form', () => {
  const f = open(files, '说明工具怎样借出和归还');
  const quoted = f.write(head, '## 借出\n原式如下。\n```\n## 不是标题\n依据 不是依据\n```\n过期即拒绝。\n依据 desk/loan.py#L1-L5\n');
  assert.equal(quoted.body.result, 'saved', quoted.raw);
  assert.equal(quoted.body.items.length, 2);
  f.put('desk/loan.py', files['desk/loan.py'].replace('today > tool.due', 'today >= tool.due'));
  const stale = f.write({ target: quoted.body.items[0].ref }, '## 归还\n逾期返回 LATE。\n依据 desk/loan.py#L8-L11\n');
  assert.notEqual(stale.body.result, 'saved', stale.raw);
});

test('inline code at the start of a line, a name ending in # and an indented example keep their meaning', () => {
  const f = open(files, '说明工具怎样借出和归还');
  const saved = f.write(head, '## 调用 C#\n```REFUSED``` 表示过期拒绝。\n依据合同约定的期限另行登记。\n\n    依据 other.py#L1-L2\n依据 desk/loan.py#L1-L5\n\n## 归还 ##\n```LATE``` 表示逾期。\n依据 desk/loan.py#L8-L11\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  const claims = f.run(['review', f.task, '--section', '/candidate/claims', '--page-size', '50']).review.records.map(row => row.value);
  assert.deepEqual(claims.slice(-2).map(row => [row.scope, row.evidence.length]), [['调用 C#', 1], ['归还', 1]]);
  assert.match(JSON.stringify(claims.at(-2)), /依据合同约定的期限另行登记。.*依据 other\.py#L1-L2/);
  const kept = f.write({ replace: saved.body.items[1].ref, reason: '只适用窗口', scope: '仅窗口' }, lend);
  assert.equal(kept.body.result, 'invalid_arguments');
  assert.match(kept.raw, /沿用原条的 kind 与 scope/);
});

test('an original cited only by position is checked again before the change is handed over', () => {
  const f = open({ ...files, 'desk/loan.d.ts': 'export interface Loan {\n  limit: 2;\n}\n' }, '说明工具怎样借出和归还');
  const first = f.write({ type: 'BusinessObject', name: '工具借用' }, '## 登记\n借出时登记持卡人。\n依据 说明/借用.md#L1-L3\n');
  assert.equal(f.write({ target: first.body.items[0].ref, kind: 'implementation' }, '## 件数\n每人限借 2 件。\n依据 desk/loan.d.ts#L1-L3\n').body.result, 'saved');
  assert.equal(f.run(['prepare', f.task]).result, 'prepared');
  f.put('desk/loan.d.ts', 'export interface Loan {\n  limit: 5;\n}\n');
  const late = f.call(['prepare', f.task]);
  assert.equal(late.body.result, 'stale_input', late.raw);
});

test('command help answers without a workspace and shows a usable draft', () => {
  const f = open(files, '说明工具怎样借出和归还');
  const help = f.call(['write', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.body.usage, /^kb\.cmd write <任务>/);
  assert.match(help.body.example, /^format: kb\.prose\/1/);
  assert.match(f.call(['nothing']).body.usage, /write/);
});

test('a name used by several originals, a later identity and a draft kept in a file need no extra steps', () => {
  const f = open({ ...files, 'rules.md': '# 借用规则\n\n工具借用须当面登记，逾期归还记一次提醒。\n', '说明/借用.md': '# 工具借用\n\n工具借用时登记持卡人。\n' }, '说明工具怎样借出和归还');
  const file = join(f.root, '稿.txt');
  writeFileSync(file, ['format: kb.prose/1', 'at: ' + f.at(), 'type: BusinessObject', 'name: 工具借用', '',
    '## 登记\n借用须当面登记并记下持卡人。\n依据 rules.md#L3-L3、说明/借用.md#L1-L3'].join('\n'));
  const first = f.call(['write', f.task, '--request-file', file, '--summary']);
  assert.equal(first.body.result, 'saved', first.raw);
  assert.deepEqual(first.body.items.map(row => row.reason), [undefined, undefined], 'a shared name is not a reason to stop');

  const local = f.write({ type: 'BusinessObject', name: '借还台', kind: 'implementation' }, lend);
  assert.match(local.body.items[0].reason, /局部对象/);
  const bound = f.write({ target: local.body.items[0].ref, anchor: 'def lend(tool, card)' },
    '## 持有人\n借出时登记卡片持有人。\n依据 desk/loan.py#L1-L5\n');
  assert.equal(bound.body.result, 'saved', bound.raw);
  assert.match(bound.body.items[0].reason, /无需改写/);

  // One end of a long reply is enough to act on.
  const ready = f.call(['prepare', f.task]);
  assert.ok(ready.raw.length > 4096);
  const { recap } = ready.body;
  assert.deepEqual([recap.result, recap.patch], ['prepared', ready.body.patch], JSON.stringify(recap));
  assert.ok(ready.raw.slice(-3000).includes('"recap"'));
  assert.equal(f.call(['status']).body.recap, undefined);
});
