// A sentence that carries every word can still say the opposite, or let go of what it used to rule out. What the author
// sees then is the original beside the present sentence, once, and never a verdict.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const intake = `def gate(parcel):
    if parcel.sealed and parcel.weighed:
        return 'ACCEPT'
    return 'HOLD'

def label(parcel):
    if parcel.fragile:
        return 'RED'
    return 'PLAIN'
`;
const says = { right: 'parcel.sealed 且 parcel.weighed 时返回 ACCEPT，否则返回 HOLD。', turned: 'HOLD 是一般结果。返回 ACCEPT 的条件是 parcel.sealed 且 parcel.weighed。',
  negated: '不满足 parcel.sealed 且 parcel.weighed 的返回 HOLD，都满足的返回 ACCEPT。', swapped: 'parcel.sealed 且 parcel.weighed 时返回 HOLD，否则返回 ACCEPT。' };

function gate() {
  const f = open({ 'intake.py': intake }, '说明 gate 的收件条件和标签');
  const first = f.write({ name: 'gate', type: 'Capability', kind: 'implementation' },
    '## 收件\n包裹送到后直接收下。\n依据 intake.py#L1-L4\n\n## 标签\nparcel.fragile 的返回 RED，其余返回 PLAIN。\n依据 intake.py#L6-L9\n').body;
  let ref = first.items.find(row => row.id === '收件').ref;
  const prepare = () => f.run(['prepare', f.task, '--summary']);
  return { f, first, prepare, say(text) {
    const body = f.write({ replace: ref, reason: '调整说明' }, '## 收件\n' + text + '\n依据 intake.py#L1-L4\n').body;
    assert.equal(body.result, 'saved', JSON.stringify(body.gaps));
    ref = body.items[0].ref;
    return body;
  } };
}

test('a condition comes with the sentence that speaks of it, and is read again beside a neighbour once it is written', () => {
  const { prepare, say } = gate();
  const [row] = prepare().unwritten.conditions;
  assert.deepEqual(row, { at: 'intake.py#L2-L2', when: 'parcel.sealed and parcel.weighed', then: "return 'ACCEPT'", else: "return 'HOLD'", said: '包裹送到后直接收下。' });
  assert.equal(say(says.right).reviewHint, undefined);
  const ready = prepare();
  assert.equal(ready.unwritten.conditions, undefined);
  assert.deepEqual(ready.unwritten.reread, [{ at: 'intake.py#L2-L2', when: 'parcel.sealed and parcel.weighed', then: "return 'ACCEPT'", else: "return 'HOLD'", now: says.right },
    { at: 'intake.py#L7-L7', when: 'parcel.fragile', then: "return 'RED'", else: "return 'PLAIN'", now: 'parcel.fragile 的返回 RED，其余返回 PLAIN。', beside: true }]);
  assert.match(ready.next, /^先看 unwritten 的 reread/u);
  // Once is enough. Another wording of the same thing raises nothing.
  for (const text of [says.turned, says.negated]) {
    assert.equal(say(text).reviewHint, undefined, text);
    assert.equal(prepare().unwritten, undefined, text);
  }
});

test('a question quotes the sentence that speaks of the place, not the whole paragraph around it', () => {
  const originals = { 'intake.py': intake.replace(/ {4}if parcel.sealed and parcel.weighed:\n.*\n.*\n/, "    route = 'FAST' if parcel.sealed and parcel.weighed else 'SLOW'\n    return route\n") };
  const sentence = '包裹先看 sealed 有没有贴好。';
  const text = 'format: kb.prose/1\nname: gate\ntype: Capability\nkind: implementation\n' +
    '\n## 收件\n收件窗口上午九点开始接待，来件先登记寄件人和联系电话，再放到待检架上排队，午休时间照常接待。' + '来访的人请在门口取号，叫到号再进窗口。'.repeat(3) + sentence + '\n依据 intake.py#L1-L3\n\n## 标签\nparcel.fragile 的返回 RED，其余返回 PLAIN。\n依据 intake.py#L5-L8\n';
  // A brief reply lists the entries without their wording. The question still carries the sentence.
  for (const brief of [[], ['--summary']]) {
    const f = open(originals, '说明 gate 的收件条件和标签');
    const { raw, body: { items, reviewHint } } = f.call(['write', f.task, '--request-file', '-', ...brief], text.replace('\n', '\nat: ' + f.at() + '\n'));
    assert.ok(Buffer.byteLength(raw.slice(0, raw.indexOf('"useCheck"'))) < 1024, 'the check still starts early');
    assert.deepEqual([reviewHint.site, reviewHint.original, reviewHint.draft, reviewHint.draftAt, reviewHint.clipped],
      ['intake.py:2', "route = 'FAST' if parcel.sealed and parcel.weighed else 'SLOW'", sentence, 'items/1', undefined], brief[0]);
    assert.equal(items[1].id, '收件');
    assert.equal('after' in items[1], !brief.length);
  }
  // A paragraph that fits is shown whole. The one sentence picked from it may not be the one that decides.
  const short = '登记 sealed 的由前台保管。贴好并称过的走快线，其余走慢线。';
  const next = open({ 'intake.py': "def gate(parcel):\n    route = 'FAST' if parcel.sealed and parcel.weighed else 'SLOW'\n    return route\n" }, '说明 gate 的收件条件');
  assert.equal(next.write({ name: 'gate', type: 'Capability', kind: 'implementation' }, '## 收件\n' + short + '\n依据 intake.py#L1-L3\n').body.reviewHint.draft, short);
});

test('two results that changed places are shown with the original, once, until the sentence is put right', () => {
  const { prepare, say } = gate();
  say(says.right); prepare();
  const written = say(says.swapped);
  assert.match(written.reviewHint.question, /第2行成立时是「return 'ACCEPT'」，不成立时是「return 'HOLD'」。改写后，这个条件接到了「return 'HOLD'」/u);
  assert.equal(written.reviewHint.site, 'intake.py:2');
  assert.equal(written.reviewHint.draft, says.swapped);
  const { conditions } = prepare().unwritten;
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].crossed, true);
  assert.equal(conditions[0].said, says.swapped);
  // The same reply to the same draft, and silence for a mere rewording of it.
  assert.deepEqual(prepare().unwritten.conditions, conditions);
  assert.equal(say(says.swapped.replace('时返回', '的，返回')).reviewHint, undefined);
  assert.equal(prepare().unwritten, undefined);
  say(says.right);
  assert.deepEqual(prepare().unwritten.reread.map(row => row.now), [says.right, 'parcel.fragile 的返回 RED，其余返回 PLAIN。']);
  assert.ok(say(says.swapped).reviewHint, 'turning it round again is a new question');
});

test('the first draft can have it the wrong way round, and a sentence about another place does not make up for this one', () => {
  const twice = `def morning(slot):
    if slot.reserved:
        return 'OPEN'
    return 'CLOSED'

def evening(slot):
    if slot.reserved:
        return 'CLOSED'
    return 'OPEN'
`;
  const write = (morning, evening) => {
    const f = open({ 'slots.py': twice }, '说明早晚时段怎样开放');
    return f.write({ name: '时段开放', type: 'Capability', kind: 'implementation' }, `## 早\n${morning}\n依据 slots.py#L1-L4\n\n## 晚\n${evening}\n依据 slots.py#L6-L9\n`).body.reviewHint;
  };
  const right = ['slot.reserved 时返回 OPEN，否则返回 CLOSED。', 'slot.reserved 时返回 CLOSED，否则返回 OPEN。'];
  assert.equal(write(...right), undefined);
  assert.match(write(right[1], right[1]).question, /第2行.*接到了「return 'CLOSED'」/u);
  const { question, draft } = write('早上按预约开放。', right[1]);
  assert.match(question, /第2行/u);
  assert.equal(draft, '早上按预约开放。', 'not the sentence about the evening');
  // The same words in both places are right for one of them. The question leads to the other.
  assert.equal(write(right[1], right[1]).draftAt, 'items/1');
  assert.equal(write(right[0], right[0]).draftAt, 'items/2');
});

const before = '借阅证办理\n普通借阅证可以代办。\n珍本阅览证不允许代办。\n';
const later = '自五月起，代办统一改为委托办理。\n此前已经登记的代办照原登记办结。\n珍本阅览证不允许委托办理。\n';
const kinds = { taken: '五月前已经登记的代办照原登记办结；五月起珍本阅览证不允许委托办理。', kept: '五月前珍本阅览证不允许代办，五月起珍本阅览证不允许委托办理。',
  reworded: '珍本阅览证不得代办，也不得委托办理。', granted: '五月前经馆长特批登记的珍本阅览证代办照原登记办结；五月起珍本阅览证不允许委托办理。' };

test('a restriction its replacement no longer makes stands beside the clause that goes on about the same thing', () => {
  const base = open({ 'spring.md': before }, '借阅证怎样办理');
  base.write({ type: 'Scenario', name: '借阅证办理', kind: 'document' }, '## 普通证\n普通借阅证可以代办。\n依据 spring.md#L1-L2\n\n## 珍本证的限制\n珍本阅览证不允许代办。\n依据 spring.md#L3-L3\n');
  base.adopt();
  const revise = kind => {
    const f = open({ 'spring.md': before, 'may.md': later + (kind === 'granted' ? '经馆长特批的珍本阅览证，五月前登记的代办也照原登记办结。\n' : '') }, '新通知到了，请更新办理说明', { shared: base.knowledge });
    const { ref } = f.run(['review', f.task, '--section', '/writeReferences', '--page-size', '50']).review.records.map(row => row.value)
      .find(row => row.kind === 'claim' && JSON.stringify(row).includes('珍本阅览证不允许代办'));
    const saved = f.write({ replace: ref, reason: '五月起改为委托办理' }, `## 更新\n${kinds[kind]}\n依据 may.md#L1-L${kind === 'granted' ? 4 : 3}、spring.md#L3-L3\n`).body;
    assert.equal(saved.result, 'saved', JSON.stringify(saved.gaps));
    return { f, saved, ready: f.run(['prepare', f.task, '--summary']) };
  };
  const { f, saved, ready } = revise('taken');
  assert.equal(saved.reviewHint.was, '珍本阅览证不允许代办');
  assert.equal(saved.reviewHint.draft, '五月前已经登记的代办照原登记办结');
  assert.equal(saved.reviewHint.draftAt, 'items/0');
  assert.deepEqual(ready.unwritten.revised, [{ was: '珍本阅览证不允许代办', now: '五月前已经登记的代办照原登记办结' }]);
  assert.match(ready.next, /核对换稿后不再限定的旧句/u);
  // Written back and lost again, it is asked again.
  const say = (ref, text) => f.write({ replace: ref, reason: '再改' }, `## 更新\n${text}\n依据 may.md#L1-L3、spring.md#L3-L3\n`).body;
  const back = say(saved.items[0].ref, '珍本阅览证不允许代办。');
  assert.equal(back.reviewHint?.was, undefined);
  assert.equal(say(back.items[0].ref, '五月前已经登记的代办照原登记办结。').reviewHint.was, '珍本阅览证不允许代办');
  f.run(['prepare', f.task, '--summary']);
  // Asked once. Work on something else does not bring it back.
  const further = ['## 办结\n已登记的代办照原登记办结。\n依据 may.md#L2-L2\n'];
  const target = f.write({ type: 'Scenario', name: '借阅证办理', kind: 'document' }, ...further).body.items[0].choices[0].ref;
  const { result, reviewHint } = f.write({ target }, ...further).body;
  assert.deepEqual([result, reviewHint?.was], ['saved', undefined]);
  assert.equal(f.run(['prepare', f.task, '--summary']).unwritten?.revised, undefined);
  // An approved exception may well replace the old rule. The author decides that with both sentences at hand.
  assert.equal(revise('granted').saved.reviewHint.was, '珍本阅览证不允许代办');
  for (const kind of ['kept', 'reworded']) {
    const { saved: quiet, ready: done } = revise(kind);
    assert.equal(quiet.reviewHint?.was, undefined, kind);
    assert.equal(done.unwritten?.revised, undefined, kind);
  }
});
