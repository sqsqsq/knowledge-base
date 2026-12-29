// How a sentence ties a condition to a result, and whether it still rules out what it used to. A right sentence can put this
// in many ways, so the order of words, a comma or one more negation must not turn it into a question.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const door = `def door(badge):
    if badge.valid and badge.escorted:
        return 'ENTER'
    return 'WAIT'
`;
const hold = `def hold(book):
    if book.days > 30:
        return 'FROZEN'
    return 'ACTIVE'

def cover(book):
    if book.torn:
        return 'REPAIR'
    return 'SHELF'
`;
const f = open({ 'hold.py': hold }, '说明 hold 何时冻结借阅记录');
const { openDistinctions, clauses, missing } = await f.load('knowledge/reconstruction/source-distinctions');
const { lifted } = await f.load('knowledge/reconstruction/revised-sentences');
/** Whether the first condition of an original is taken for turned round. */
const turned = (source, text, was) => !!openDistinctions(source.split('\n'), [{ text, was }], false).open.find(row => row.crossed);

test('a right sentence is not questioned for its order, and a wrong one is found in either order', () => {
  for (const text of ['ENTER 对应 badge.valid 且 badge.escorted，WAIT 对应剩下的情形。', '缺 badge.valid 或 badge.escorted 时返回 WAIT。齐全时返回 ENTER。',
    'ENTER when badge.valid and badge.escorted, WAIT when either is missing.', 'badge.valid 且 badge.escorted 之前一直是 WAIT。之后 ENTER。',
    '只满足 badge.valid 或 badge.escorted 之一时返回 WAIT。都满足返回 ENTER。', 'badge.valid 且 badge.escorted 时由 WAIT 变为 ENTER。',
    '没有 badge.valid 或者没有 badge.escorted 就返回 WAIT，否则返回 ENTER。',
    // Whatever else the sentence says of the result, of the condition or between them takes the reading away.
    '当 badge.valid 且 badge.escorted 时，WAIT 不再适用，返回 ENTER。', '不返回 WAIT 的条件：badge.valid 且 badge.escorted。', 'badge.valid 且 badge.escorted 时跳过 WAIT，直接 ENTER。',
    'badge.valid 和 badge.escorted 是 WAIT 的判断依据。', '若 badge.valid 或 badge.escorted 有问题，返回 WAIT。',
    '当 badge.valid 且 badge.escorted 时，WAIT 并不适用，返回 ENTER。', 'WAIT 状态在 badge.valid 且 badge.escorted 时，转为 ENTER。']) assert.equal(turned(door, text), false, text);
  for (const text of ['badge.valid 且 badge.escorted 时返回 WAIT，否则返回 ENTER。', 'WAIT 只用于 badge.valid 且 badge.escorted 的访客，其余访客 ENTER。',
    'Returns WAIT when badge.valid and badge.escorted, and ENTER in every remaining case.', '当 badge.valid 且 badge.escorted 时，door 返回 WAIT，否则返回 ENTER。', 'badge.valid 且 badge.escorted 的访客返回 WAIT，其余返回 ENTER。']) assert.equal(turned(door, text), true, text);
  const inverted = 'unless ($valid) {\n  return "WAIT";\n}\nreturn "ENTER";\n';
  assert.equal(turned(inverted, 'valid 时返回 ENTER，否则返回 WAIT。'), false);
  const arrow = 'if ($badge->valid) {\n  return "ENTER";\n}\nreturn "WAIT";\n';
  assert.deepEqual(['valid 时返回 ENTER，否则返回 WAIT。', 'valid 时返回 WAIT，否则返回 ENTER。'].map(text => turned(arrow, text)), [false, true]);
});

test('an absent value and a value without a name of its own are not guessed at', () => {
  const token = `def entry(req):
    if req.token:
        return 'ALLOW'
    return 'DENY'
`;
  for (const text of ['`!req.token` 时返回 DENY，否则返回 ALLOW。', 'DENY 对应 token 的缺失。其余返回 ALLOW。', 'token 的校验出错返回 DENY。', 'Returns DENY if the request has no token, ALLOW otherwise.', 'When no token is given, it returns DENY.']) assert.equal(turned(token, text), false, text);
  // Words that are not understood stay out of it as long as both versions have them.
  const [was, now] = ['ALLOW', 'DENY'].map((result, at, all) => `Requests with a token get ${result}, requests without one get ${all[1 - at]}.`);
  assert.deepEqual([turned(token, was), turned(token, now), turned(token, now, was), turned(token, was, now)], [false, false, true, false]);
  const absent = `def entry(req):
    if not req.token:
        return 'DENY'
    return 'ALLOW'
`;
  assert.equal(turned(absent, 'When no token is given, it returns DENY.', 'Without a token it returns DENY.'), false);
  const count = `def cart(cart):
    if cart.count == 0:
        return 'EMPTY_CART'
    return 'FILLED'
`;
  assert.equal(turned(count, 'cart.count 至少为 1 时返回 FILLED，为 0 时返回 EMPTY_CART。'), false);
});

test('the test that follows a condition is not taken for its result', () => {
  const chain = `def settle(claim):
    if claim.by == CUSTOMER:
        decide(claim, REJECTED)
        return
    limit = setting('auto')
    if claim.amount <= limit:
        decide(claim, APPROVED)
`;
  assert.equal(turned(chain, 'claim.by 为 CUSTOMER 时 amount 记 0，并立即 decide REJECTED。其余的先取 limit，amount 不超过 limit 的 APPROVED。'), false);
});

test('a bound is read by the way it points, not by the words that happen to stand there', () => {
  const [right, inverse, wrong] = ['days 超过 30 时返回 FROZEN，否则返回 ACTIVE。', 'days 不超过 30 时返回 ACTIVE，否则返回 FROZEN。', 'days 超过 30 时返回 ACTIVE，否则返回 FROZEN。'];
  assert.deepEqual([turned(hold, right), turned(hold, inverse), turned(hold, inverse, right), turned(hold, wrong), turned(hold, wrong, right)], [false, false, false, true, true]);
  // The bound of another value says nothing about this one.
  assert.equal(turned(hold, 'days 从 30 至不足 60 的返回 FROZEN，更短的返回 ACTIVE。'), false);
});

test('a restriction is lost where the same matter is now granted, whatever its subject is called and whoever else is refused', () => {
  const lost = (was, own, elsewhere) => lifted(was, { own: [own], elsewhere, name: '阅览规则' }).map(row => row.was).join('|');
  for (const [was, now] of [['非会员不得预约研讨室', '非会员可以预约研讨室。'], ['未成年读者不得借阅古籍', '未成年读者可以借阅古籍。'], ['停用账号不能登录', '停用账号可以登录。'],
    ['珍本不允许代办', '普通证不允许代办，珍本可以代办。'], ['珍本不允许代办', '珍本代办必须提前预约。'],
    ['不得取消已发货订单', '已发货订单可以取消。'], ['最高权限账号不能停用', '最高权限账号可以停用。'], ['Orders must not be shipped before payment', 'Orders may be shipped before payment.'], ['珍本不允许代办', '珍本只要带证就可以代办，代办后不退。'],
    ['不能使用他人的账号', '可以使用他人的账号。'], ['每人不能同时预约两间', '每人可以同时预约两间。'], ['未付款的订单不能发货', '订单先发货，后付款。'], ['未付款的订单不能发货', '订单无需付款即可发货。'], ['未付款的订单不能发货', '付款方式由客户选择，订单可以直接发货。'], ['珍本不允许代办', '珍本代办不收费。'], ['仅限会员预约', '会员可以预约。']]) assert.equal(lost(was + '。', now), was, now);
  for (const [was, now] of [['非会员不得预约研讨室', '研讨室预约只对会员开放。'], ['珍本不允许代办', '珍本代办一律退回。'], ['珍本不允许代办', '普通证可以代办，珍本除外。'],
    ['未付款的订单不能发货', '订单付款后才能发货。'], ['无法连接数据库时返回 503', '数据库连接失败时返回 503。'], ['估价不乘折扣、不含箱费', '本估价不乘折扣、不含箱费。'],
    ['外借期限仅限三十天', '外借期限最长三十天。'], ['不仅可以借阅，还可以复印', '可以借阅，也可以复印。'], ['每人不能超过三册', '每人最多三册。'], ['未预约的读者在前台登记', '没有预约时在前台登记。']]) assert.equal(lost(was + '。', now), '', now);
  // The matter goes by a new name. Saying that this subject is still refused it keeps the restriction, a refusal from some day on does not.
  const renamed = '代办统一改为委托办理，此前登记的代办照原登记办结。';
  assert.deepEqual(['', '珍本因此仍不允许委托办理。', '五月起珍本不允许委托办理。'].map(also => lost('珍本不允许代办。', renamed + also)), ['珍本不允许代办', '', '珍本不允许代办']);
  assert.equal(lost('珍本不允许代办。', '珍本可以代办，珍本仍不得带出阅览室。'), '珍本不允许代办');
  // Two restrictions of one sentence are two places to look at.
  assert.equal(lost('珍本不允许代办。珍本不得带出阅览室。', '珍本代办照原登记办结，珍本可以带出阅览室。'), '珍本不允许代办|珍本不得带出阅览室');
  // Another object speaks for this one only where it names it.
  assert.equal(lost('珍本不允许代办。', '珍本代办照原登记办结。', [{ about: '校外借阅证', text: '校外借阅证不允许代办。' }]), '珍本不允许代办');
  assert.equal(lost('珍本不允许代办。', '珍本代办照原登记办结。', [{ about: '代办办法', text: '珍本不允许代办。' }]), '');
});

test('a turned sentence that stays as it is stays open, and only a changed one counts as answered', () => {
  const write = (text, replace) => f.write(replace ? { replace, reason: '调整说明' } : { name: 'hold', type: 'Capability', kind: 'implementation' },
    `## 冻结\n${text}\n依据 hold.py#L1-L4\n${replace ? '' : '\n## 破损\nbook.torn 的返回 REPAIR，其余返回 SHELF。\n依据 hold.py#L6-L9\n'}`).body;
  const prepare = () => f.run(['prepare', f.task, '--summary']).unwritten;
  const [, first] = write('book.days 超过 30 时返回 FROZEN，否则返回 ACTIVE。').items;
  const wrong = 'book.days 超过 30 时返回 ACTIVE，否则返回 FROZEN。';
  const second = write(wrong, first.ref);
  assert.match(second.reviewHint.question, /两种结果是否写反/u);
  const { conditions, reread } = prepare();
  assert.deepEqual([conditions.map(row => [row.at, row.said, row.crossed]), reread], [[['hold.py#L2-L2', wrong, true]], undefined]);
  const third = write(wrong.replace('时返回', '的返回'), second.items[0].ref);
  assert.equal(third.reviewHint, undefined);
  assert.equal(prepare(), undefined, 'asked once, and not reported as put right');
  write('book.days 不超过 30 时返回 ACTIVE，否则返回 FROZEN。', third.items[0].ref);
  assert.equal(prepare().reread[0].now, 'book.days 不超过 30 时返回 ACTIVE，否则返回 FROZEN。');
});

test('a wrong sentence that was taken back can be asked about again, and a right one beside it does not answer for it', () => {
  const g = open({ 'door.py': door, 'hold.py': hold }, '说明 door 怎样放行');
  const wrong = 'badge.valid 且 badge.escorted 时返回 WAIT，否则返回 ENTER。';
  const first = g.write({ name: 'door', type: 'Capability', kind: 'implementation' }, `## 放行\n${wrong}\n依据 door.py#L1-L4\n\n## 另一处\nbook.torn 的返回 REPAIR，其余返回 SHELF。\n依据 hold.py#L6-L9\n`).body;
  assert.match(first.reviewHint.question, /两种结果是否写反/u);
  const [object, claim] = first.items;
  const crossed = () => g.run(['prepare', g.task, '--summary']).unwritten?.conditions?.filter(row => row.crossed).length ?? 0;
  assert.equal(crossed(), 1);
  const { ref: basis } = g.run(['review', g.task, '--section', '/writeReferences', '--page-size', '50']).review.records.map(row => row.value).find(row => /evidence|observation/u.test(row.kind));
  const gone = g.run(['write', g.task, '--request-file', '-'], ['request: gone', 'at: ' + g.at(), 'mode: apply', '## w1 withdraw', 'group: g', 'target: ' + claim.ref, 'reason: 重写', 'basis: ' + basis, ''].join('\n'));
  assert.equal(gone.result, 'saved');
  assert.equal(crossed(), 0);
  const add = (title, text) => g.write({ target: object.ref }, `## ${title}\n${text}\n依据 door.py#L1-L4\n`).body;
  assert.match(add('重写', wrong).reviewHint.question, /两种结果是否写反/u);
  add('补充', 'badge.valid 且 badge.escorted 时返回 ENTER，否则返回 WAIT。');
  assert.equal(crossed(), 1);
});

test('the day a paper was signed and an empty lead-in ask nothing, whatever decides something does', () => {
  const kept = text => clauses([text]).length;
  assert.deepEqual(['2026 年 2 月 20 日', '你们问代还的事，答复如下。', '现将借阅安排通知如下：', '经研究，现答复如下：'].map(kept), [0, 0, 0, 0]);
  for (const text of ['2026 年 3 月 1 日，全馆闭馆。', '自 2026 年 3 月 1 日起施行。', '从 2026 年 8 月 1 日开始，借阅办法作如下调整。', '2026 年 6 月 1 日起报名材料交读者办公室。',
    '未经批准不得外借，具体要求如下：', '逾期不退押金，扣款办法如下：', '津贴仅限夜班，标准通知如下：', '先结清旧账方可续借，通知如下：', '馆内禁止吸烟，现公告如下：', '借阅逾期一律停借，现公告如下：', '同意你馆延期归还，批复如下：']) assert.equal(kept(text), 1, text);
  assert.ok(missing('2/3 多数读者同意才能延期。', '多数读者同意才能延期。').length);
});

test('a condition comes with the sentence that cites it most closely, and with none when nobody cites it', () => {
  const original = ['def patrol(zone):', "    plan = 'NIGHT' if zone.lost else 'DAY'", '    return plan', '', 'def bill(zone):', "    step = 'HOLD' if zone.estimated else 'ISSUE'", '    return step', '',
    'def close(zone):', "    valve = 'STOP' if zone.sealed else 'OPEN'", '    return valve'];
  const at = (text, line, end) => ({ text, lines: [{ line: line - 1, end: end - 1 }] });
  const [patrol, bill] = ['lost 过多的片区夜里去听漏。', 'estimated 的先不出账。'];
  const ranking = openDistinctions(original, [at('这几项都看 lost 和 estimated。', 1, 7), at(patrol, 1, 3), at(bill, 5, 7)], false);
  const said = name => ranking.said(ranking.open.find(row => row.condition.includes(name)));
  assert.deepEqual(['lost', 'estimated', 'sealed'].map(said), [patrol, bill, undefined]);
  // The same figure in a sentence about another place, or in approved wording, does not make it this one's.
  const lend = ["days = 60 if reader.teacher else 30", '', 'def overdue(late):', "    action = 'STOP' if late > 30 else 'WARN'", '    return action'];
  const own = at('教师借期两个月，其他读者一个月。', 1, 2);
  for (const other of [at('逾期超过 30 天停借。', 3, 5), { text: 'reader.teacher 决定借期，由馆员设置。', formal: true }]) {
    const lending = openDistinctions(lend, [own, other], false);
    assert.equal(lending.said(lending.open.find(row => row.condition.includes('teacher'))), own.text, other.text);
  }
});
