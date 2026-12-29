import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

// Three separately registered sources describe one library loan. No technical convention is installed.
const code = { 'loan.py': "def renew(loan, reader, bus):\n    loan.due = loan.due + loan.period\n    bus.publish('loan.renewed', loan)\n    return loan\n" };
const listener = { 'mailer.js': "bus.on('loan.renewed', loan => {\n  if (loan.reader.optOut) {\n    return\n  }\n  mail.send(loan.reader, loan.due)\n})\n" };
const rules = { 'loan-rules.md': '# 借阅规则\n\n读者可以续借图书。\n\n图书已被他人预约时，不得续借。\n' };
const head = { type: 'BusinessObject', name: '续借', kind: 'implementation', source: 'notes' };
const asked = answer => answer.body.reviewHint;

test('from the code, the other end in a different source is found with its own condition', () => {
  const f = open(code, '说明图书续借', { more: { mailer: listener, rules } });
  const saved = f.write(head, '## 续借\n续借把到期日顺延一个借期，并发布 loan.renewed。\n依据 loan.py#L1-L4\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  const hint = asked(saved);
  assert.deepEqual([hint?.source, hint?.site], ['mailer', 'mailer.js:2'], saved.raw.slice(0, 1500));
  assert.match(hint.question, /尚未取材.*成立时是「return」，不成立时是「mail\.send\(loan\.reader, loan\.due\)」/);
  // A shared name is a place to look. The reply never states that the two ends are connected.
  assert.doesNotMatch(hint.question, /调用|接通|触发/);
  // The author can cite the place exactly as it was shown.
  const next = f.write({ target: saved.body.items[0].ref, source: 'mailer' }, '## 通知\n读者未退订时按新到期日发邮件，已退订的不发。\n依据 mailer.js#L1-L6\n');
  assert.equal(next.body.result, 'saved', next.raw);
  assert.notEqual(asked(next)?.source, 'mailer', JSON.stringify(asked(next)));
});

test('from the document alone, code that acts on the same object is offered, and one end by itself stays usable', () => {
  const f = open(rules, '说明图书续借', { more: { mailer: listener, desk: { 'renewal.py': "RULE = '续借'\n\n\ndef check(loan):\n    if loan.renewals >= 2:\n        raise Rejected('续借次数已满')\n    return True\n" } } });
  const saved = f.write({ ...head, kind: 'document' }, '## 续借\n读者可以续借图书，已被他人预约的不得续借。\n依据 loan-rules.md#L1-L5\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  assert.equal(asked(saved)?.source, 'desk', saved.raw.slice(0, 1500));

  const alone = open(rules, '说明图书续借', { more: { other: { 'menu.md': '# 食堂\n\n周末不供应早餐。\n' } } });
  const kept = alone.write({ ...head, kind: 'document' }, '## 续借\n读者可以续借图书，已被他人预约的不得续借。\n依据 loan-rules.md#L1-L5\n');
  assert.equal(kept.body.result, 'saved');
  assert.equal(asked(kept), undefined);
});
