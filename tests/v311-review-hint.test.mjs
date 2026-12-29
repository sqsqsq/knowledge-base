import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const kiln = `def load(kiln, tray, now):
    if tray.glaze == 'WET':
        return 'HOLD'
    if kiln.heat > tray.limit:
        kiln.vent()
        return 'COOLING'
    tray.shelf = kiln.free_shelf()
    if tray.shelf is None:
        return 'QUEUED'
    kiln.start(tray, now)
    return 'FIRING'
`;
const head = { type: 'BusinessObject', name: '入窑', kind: 'implementation' };
const limit = answer => {
  const { raw, body } = answer;
  assert.ok(Buffer.byteLength(raw.slice(0, raw.indexOf('"useCheck"'))) < 1024, 'the check starts early enough for a short window');
  assert.ok(Buffer.byteLength(JSON.stringify(body.useCheck)) <= 32 * 1024);
  if (body.reviewHint) {
    assert.ok(body.useCheck.next.some(action => action.items.includes(body.reviewHint.id)));
  }
  return body.reviewHint;
};

test('three separate conditions in one cited original stay reachable after a fix, a refusal and a restart', () => {
  const f = open({ 'kiln.py': kiln }, '说明坯件怎样入窑');
  const basis = '\n依据 kiln.py#L1-L11\n';
  const first = f.write(head, '## 入窑\n坯件送入窑中后开始烧制，返回 FIRING。' + basis);
  const one = limit(first);
  assert.ok(one, first.raw);
  assert.match(one.site, /^kiln\.py:/);
  assert.match(first.note, /^待核：/);
  assert.ok(first.note.includes(one.question));
  const claim = first.body.items[1].ref;

  // The author disagrees and rewords the sentence. The same question is not asked again.
  const second = f.write({ replace: claim, reason: '换个说法' }, '## 入窑\n送窑后随即烧制，得到 FIRING。' + basis);
  const two = limit(second);
  assert.ok(two, second.raw);
  assert.notEqual(two.id, one.id);

  // Now the second condition is written. The remaining one still appears from a new process.
  const third = f.write({ replace: second.body.items[0].ref, reason: '补条件' },
    '## 入窑\n没有空层（shelf 为 None）时返回 QUEUED，否则送窑烧制并返回 FIRING。' + basis);
  const three = limit(third);
  assert.ok(three, third.raw);
  assert.equal(new Set([one.id, two.id, three.id]).size, 3);
  const shown = [one, two, three].map(hint => hint.site).join(' ');
  for (const line of [2, 4, 8]) assert.match(shown, new RegExp('kiln\\.py:' + line + '\\b'), shown);
});

test('a complete sentence is left alone and the neighbour keeps its own answer', () => {
  const f = open({ 'kiln.py': kiln }, '说明坯件怎样入窑');
  const answer = f.write(head, '## 入窑\n釉面未干（glaze 为 WET）时返回 HOLD。窑温 heat 高于坯件上限 limit 时先通风并返回 COOLING。' +
    '没有空层（shelf 为 None）时返回 QUEUED。其余情况开始烧制并返回 FIRING。\n依据 kiln.py#L1-L11\n');
  assert.equal(answer.body.result, 'saved');
  assert.equal(limit(answer), undefined, answer.raw);
  assert.equal(answer.note, '');
});

test('a policy sentence that drops its scope is shown beside the original', () => {
  const f = open({ '制度/退换.md': '# 退换\n\n会员购买的盆栽七日内可以换新，但促销盆栽和已经分株的除外。\n' }, '说明盆栽退换');
  const answer = f.write({ type: 'BusinessObject', name: '盆栽', kind: 'document' }, '## 换新\n会员购买的盆栽七日内可以换新。\n依据 制度/退换.md#L3-L3\n');
  const hint = limit(answer);
  assert.ok(hint, answer.raw);
  assert.match(JSON.stringify(answer.body.useCheck.items.find(item => item.id === hint.id)), /促销盆栽和已经分株的除外/);
});

test('an original that was never read is offered through a shared name, and unrelated namesakes are not', () => {
  const f = open({
    'desk/submit.py': "def submit(order, bus):\n    order.state = 'PLACED'\n    bus.emit('order.placed', order.id)\n    return order.state\n",
    'depot/OnPlaced.java': `class OnPlaced {
    @Listens("order.placed")
    void handle(String id) {
        Order order = orders.find(id);
        if (order.weight() > 40) {
            order.state("SPLIT");
        } else {
            order.state("PACKED");
        }
    }
}
`,
    'tools/format.py': "def submit(form):\n    if form.wide:\n        return 'A3'\n    return 'A4'\n",
    ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`misc/n${i}.py`, `def helper${i}(row):\n    return row.value + ${i}\n`])),
  }, '说明订单提交后会怎样');
  const answer = f.write({ type: 'BusinessObject', name: '订单', kind: 'implementation' },
    '## 提交\n提交后状态为 PLACED，并发出 order.placed。\n依据 desk/submit.py#L1-L4\n');
  const hint = limit(answer);
  assert.ok(hint, answer.raw);
  assert.match(hint.site, /^depot\/OnPlaced\.java:5/);
  assert.match(hint.question, /尚未取材/);
  assert.doesNotMatch(JSON.stringify(answer.body.useCheck.next), /format\.py/);
  // Once the other end is read and written, it is no longer unread.
  const next = f.write({ target: answer.body.items[0].ref, kind: 'implementation' },
    '## 装箱\n收到 order.placed 后，重量超过 40 时状态改为 SPLIT，否则改为 PACKED。\n依据 depot/OnPlaced.java#L2-L10\n');
  assert.doesNotMatch(JSON.stringify(limit(next) ?? {}), /OnPlaced/);
});

test('suggestions can be switched off without hiding the receipt', () => {
  const f = open({ 'kiln.py': kiln }, '说明坯件怎样入窑');
  const answer = f.write(head, '## 入窑\n坯件送入窑中后开始烧制，返回 FIRING。\n依据 kiln.py#L1-L11\n', { KB_USE_CHECK_SUGGESTIONS: '0' });
  assert.equal(answer.body.result, 'saved');
  assert.equal(answer.body.reviewHint, undefined);
  assert.equal(answer.note, '');
});

test('names bind by meaning, and plain storage is not presented as an effect', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { reach, effectAt, distinctions } = await f.load('knowledge/reconstruction/source-distinctions');
  const lines = ['class Desk {', '  constructor(request) {', '    this.request = request;', '  }', '  request() {', '    if (this.shut) return null;', '    return this.next;', '  }', '}'];
  assert.equal(reach(lines, 1, 'request').defines, false);
  assert.equal(reach(lines, 4, 'request').defines, true);
  assert.equal(effectAt(lines, 1, 3), undefined);
  // A long type holds many conditions. Mentioning it does not point at any of them, while its short sibling still does.
  const type = size => ['class Desk {', ...Array.from({ length: size }, (_, i) => `  step${i}() { return ${i}; }`), '}'];
  assert.deepEqual([type(60), type(5)].map(rows => reach(rows, 0, 'Desk').defines), [false, true]);
  // An expression that cannot be split keeps its whole condition.
  const odd = distinctions(['if (ready(x) ? !held(x) : (late && !waived)) {', '  release(x);', '}']);
  assert.ok(odd.some(row => row.condition.includes('ready(x) ? !held(x) : (late && !waived)')), JSON.stringify(odd));
});

test('a guard that only passes emptiness on ranks below a condition that decides a result', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { openDistinctions } = await f.load('knowledge/reconstruction/source-distinctions');
  const scores = Object.fromEntries(openDistinctions([
    'crates = trip.crates if trip else 0', 'fee = 0 if owned else tariff[zone]', 'note = kiln.note == null ? "" : kiln.note + ";"',
    'level = row.level ?? 0', 'plan = row.plan ?? standardPlan', 'names = {t.no for t in trips if t.no}', 'open = [s for s in slots if not s.rush]',
  ], ['窑炉的费用。'], false).open.map(row => [row.line, row.score]));
  for (const [guard, decides] of [[0, 1], [2, 1], [3, 4], [5, 6]]) assert.ok(scores[guard] + 20 <= scores[decides], JSON.stringify(scores));
  // Times and amounts in one dated entry describe that day, while the same figures in a tariff row belong to the rule.
  const [entry, tariff] = ['| 07-11 | 许 | 窑温偏高，16:40 停火，复烧 31 件 |', '| 大件 | 许可 | 窑温偏高，16:40 停火，复烧 31 件 |']
    .map(row => openDistinctions([row], ['许可后窑温偏高，停火复烧。'], true).open[0]);
  assert.ok(entry.score < tariff.score, JSON.stringify([entry, tariff]));
});

test('the latest sentences are checked even after many earlier files were cited', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { citedDistinctions } = await f.load('app/production/use-check-distinctions');
  const body = 'def load(tray):\n    if tray.wet:\n        tray.state = HOLD\n    else:\n        tray.state = FIRING';
  const files = Array.from({ length: 20 }, (_, i) => ({ ref: 'r' + i, position: { source: 's', path: `n${i}.py`, version: 'v', lines: '1-5' } }));
  const raised = new Set();
  const next = () => citedDistinctions({ originals: files, read: () => body, raised,
    drafts: files.map((file, i) => ({ text: `第 ${i} 段。`, refs: [file.ref] })) }).items;
  const items = next();
  assert.ok(items.length && items.every(item => Number(/\d+/.exec(item.position.path)[0]) >= 12), JSON.stringify(items.map(item => item.position.path)));
  // Answered files give way to earlier ones instead of ending the check.
  for (let batch = items; batch.length; batch = next()) for (const item of batch) raised.add(item.id);
  assert.equal(raised.size, files.length);
});

test('a question never presents a result that hangs on a further condition as the answer', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { openDistinctions } = await f.load('knowledge/reconstruction/source-distinctions');
  const { askAbout } = await f.load('app/production/use-check-distinctions');
  const ask = (text, line) => {
    const point = openDistinctions(text.split('\n'), ['无关'], false).open.find(row => row.line + 1 === line);
    return point && askAbout(point, 1);
  };
  const deep = 'def gate(user):\n    if user.active:\n        if user.banned:\n            return "DENY"\n        return "ALLOW"\n    else:\n        return "GONE"';
  assert.match(ask(deep, 2), /成立时是第3行起的进一步处理，不成立时是「return "GONE"」/);
  assert.match(ask(deep, 3), /到「return "DENY"」为止/);
  const late = 'def fee(order):\n    if order.vip:\n        fee = 1\n        return fee\n    if order.late:\n        fee = 9\n    return fee';
  assert.match(ask(late, 2), /「fee = 1」，不成立时是第5行起/);
  const steps = 'if a > 3:\n    x = 1\nelif a > 2:\n    x = 2\nelse:\n    x = 3';
  assert.match(ask(steps, 1), /「x = 1」，不成立时是第3行起/);
  assert.match(ask(steps, 3), /「x = 2」，不成立时是「x = 3」/);
  // One line, a leading `if`, and a condition that cannot be read whole.
  assert.match(ask('if (a > 3) { x = 1; } else { x = 2; }', 1), /「x = 1」，不成立时是「x = 2」/);
  assert.match(ask('  val fee = if (total > 100) 0 else 10', 1), /「0」，不成立时是「10」/);
  assert.match(ask('    let fee = if total > 100 { 0 } else { 10 };', 1), /「0」，不成立时是「10」/);
  assert.equal(ask('if (a.ok &&\n  ' + 'b.ready && '.repeat(70) + 'c) {\n  ship(a);\n} else {\n  hold(a);\n}', 1), undefined);
  // Labels that share a body, and one that runs on into the next.
  const shared = 'switch (kind) {\n  case "A":\n  case "B":\n    ship();\n    break;\n  case "C":\n    hold();\n  default:\n    drop();\n}';
  assert.match(ask(shared, 2), /「ship\(\)」/);
  assert.doesNotMatch(ask(shared, 6), /不成立时/);
  assert.match(ask('switch kind {\n  case "C":\n    hold()\n  default:\n    drop()\n}', 2), /「hold\(\)」，不成立时是「drop\(\)」/);
});

test('only a call that filters is said to keep some rows', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { distinctions } = await f.load('knowledge/reconstruction/source-distinctions');
  const kinds = line => distinctions([line]).filter(row => row.kind === 'selection').map(row => !!row.drops);
  for (const line of ['await Promise.all(rows.map(async row => store.ship(row)));', 'useCallback(() => save(a > 1));', 'run().finally(() => a && b());',
    'installHandlers(row => row.x);', 'rpc.call(host, port > 0 && port);', 'if_ok = rows.some(row => row.x > 1);', 'at = rows.findIndex(row => row.x > 1);', 'names = rows.Select(row => row.Name);']) assert.deepEqual(kinds(line), [], line);
  for (const line of ['open = rows.filter(row => row.open);', 'first = rows.find((row) => row.id === id);', 'q = db.query(Loan).filter_by(x).where(Loan.due < today)']) assert.deepEqual(kinds(line), [false], line);
  for (const line of ['left = _.reject(rows, row => row.closed);', 'rows.removeIf(row -> row.closed);', 'left = rows.filterNot(row => row.closed)']) assert.deepEqual(kinds(line), [true], line);
});

test('a copied sentence that lost a negation, a bound, an order or a unit is not taken as complete', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { openDistinctions } = await f.load('knowledge/reconstruction/source-distinctions');
  const covered = (from, to) => openDistinctions([from], [to], true).covered.length === 1;
  for (const [from, to] of [['促销期间购买的盆栽不可以办理换新。', '促销期间购买的盆栽可以办理换新。'], ['未经店长书面同意的订单可以取消。', '经店长书面同意的订单可以取消。'],
    ['单笔金额超过30万元须由总监审批。', '单笔金额超过30元须由总监审批。'], ['一次购买三件以上的会员享受免运费。', '一次购买三件以下的会员享受免运费。'],
    ['会员签收后七日内可以申请退换货。', '会员签收后十日内可以申请退换货。'], ['至少两名值班人在场时方可开启库门。', '两名值班人在场时方可开启库门。'],
    ['发货之前需要核对收件人的联系电话。', '发货之后需要核对收件人的联系电话。'], ['仅会员可以在开馆前预约阅览座位。', '会员可以在开馆前预约阅览座位。'],
    ['Members may not renew a reserved book.', 'Members may renew a reserved book.'], ['Refunds are issued within 30 hours of the request.', 'Refunds are issued within 30 days of the request.'],
    ['Orders above 40 kg must be split before packing.', 'Orders below 40 kg must be split before packing.']]) assert.equal(covered(from, to), false, to);
  for (const [from, to] of [['会员签收后七日内可以申请退换货。', '签收后 7 天内，会员可以申请退换货。'], ['一次购买三件以上的会员享受免运费。', '会员一次购买至少 3 件，享受免运费。'],
    ['未经店长书面同意的订单不得取消。', '没有店长书面同意，订单不能取消。'], ['库温超过 30 度时停止收货。', '库温高于 30 度时停止收货。']]) assert.equal(covered(from, to), true, to);
});

test('an amount is found where the same matter goes on in another sentence, and not beside something else', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { missing, conditional } = await f.load('knowledge/reconstruction/source-distinctions');
  const from = '保管处应当在五个工作日内答复。';
  assert.deepEqual(missing(from, '保管处负责答复借阅申请。\n答复须在五个工作日内完成。'), []);
  assert.match(missing(from, '保管处负责答复借阅申请。\n寄存满五个工作日的退回。').join(), /五个工作日/);
  // Which wording makes a reader act one way or another. A character inside an ordinary word does not.
  for (const text of ['逾期的，注销登记。', '押金不足的由班组长退回。', '每日最多办理三次。', '必要时由站长批准。', '先核对表号，再归档。']) assert.equal(conditional(text), true, text);
  for (const text of ['供应商名单由采购科保管。', '登记处设若干窗口。', '数据及时更新。', '该系统由人才中心维护。', '仅供参考。']) assert.equal(conditional(text), false, text);
});

test('a hard-wrapped sentence keeps the half that holds its condition', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { clauses } = await f.load('knowledge/reconstruction/source-distinctions');
  const rows = clauses(['# 续借', '', '图书已被他人预约时，', '不得再次办理续借手续，须按期归还到馆。另行通知的除外情形见附件。', '- 残卡不能续借，先补办。', '- 遗失的按价赔偿处理。', '| 甲类 | 七日内可续借 |', '| 乙类 | 三日内可续借 |']);
  assert.deepEqual(rows.map(row => [row.line, row.end]), [[2, 3], [3, 3], [4, 4], [5, 5], [6, 6], [7, 7]]);
  assert.match(rows[0].condition, /^图书已被他人预约时，不得再次办理续借/);
  const start = performance.now();
  clauses([' '.repeat(200_000) + 'x']);
  assert.ok(performance.now() - start < 200);
});

test('joined readings name the one that holds the condition, and a long history stays within one write', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { citedDistinctions } = await f.load('app/production/use-check-distinctions');
  const text = ['def a(row):', '    row.open()', '    return row', '', '', 'def b(row):', '    if row.wet:', '        row.state = HOLD', '    else:', '        row.state = READY'];
  const at = (ref, lines) => ({ ref, position: { source: 's', path: 'a.py', version: 'v', lines } });
  const { items } = citedDistinctions({ originals: [at('one', '1-5'), at('two', '6-10')], raised: new Set(), drafts: [{ text: '甲。', refs: ['one', 'two'] }],
    read: ({ position: { lines } }) => text.slice(lines.split('-')[0] - 1, lines.split('-')[1]).join('\n') });
  assert.deepEqual(items.map(item => [item.position.lines, item.refs]), [['7-7', ['two']]]);
  const body = Array.from({ length: 1000 }, (_, i) => `def f${i}(row):\n    if row.kind${i} == 'K${i}':\n        return apply${i}(row)\n    return other${i}(row)\n`).join('');
  const originals = Array.from({ length: 32 }, (_, i) => ({ ref: 'r' + i, position: { source: 's', path: `n${i}.py`, version: 'v' } }));
  const drafts = originals.map(({ ref }, i) => ({ text: `当 kind${i} 等于 K${i} 时执行 apply${i}，否则执行 other${i}。`, refs: [ref] }));
  const start = performance.now();
  citedDistinctions({ originals, drafts, raised: new Set(), read: () => body });
  assert.ok(performance.now() - start < 5000, String(performance.now() - start));
});

test('a value that is only kept leads on to what comes of it', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { openDistinctions } = await f.load('knowledge/reconstruction/source-distinctions');
  const { askAbout } = await f.load('app/production/use-check-distinctions');
  const ask = (text, line, draft = '无关') => {
    const point = openDistinctions(text.split('\n'), [draft], false).open.find(row => row.line + 1 === line);
    return point && askAbout(point, 1);
  };
  const locker = last => `def assign(card, board):\n    if card.staff:\n        row = card.floor + 2\n        return board.nearest(row)\n    row_no = min(card.row, board.rows)\n    ${last}`;
  assert.match(ask(locker('return None'), 2), /「return board\.nearest\(row\)」，不成立时是「return None」/);
  assert.match(ask(locker('return board.scan_up(row_no)'), 2), /不成立时是「return board\.scan_up\(row_no\)」/);
  // The condition and both kept values are written. What comes of them is still open, each side by itself.
  const values = 'card.staff 成立时取 row = card.floor + 2，否则取 row_no = min(card.row, board.rows)。';
  assert.match(ask(locker('return None'), 2, values), /结果未见：第4行.*第6行「return None」/);
  assert.match(ask(locker('return None'), 2, values + '前者交给 nearest。'), /结果未见：第6行「return None」/);
  assert.equal(ask(locker('return None'), 2, values + '前者交给 nearest，后者返回空。'), undefined);
  // The kept value is the result, never arrives, or is judged once more before it is used.
  assert.match(ask('def f(a):\n    if a.open:\n        slot = a.first\n        return slot\n    return a.wait()', 2), /「slot = a\.first」/);
  assert.match(ask('def f(a):\n    if a.open:\n        slot = a.old()\n        slot = a.fresh()\n        return a.keep(slot)\n    return a.wait()', 2), /「return a\.keep\(slot\)」/);
  const judged = 'def f(a):\n    if a.open:\n        slot = a.first\n        if slot.taken:\n            return a.hold(slot)\n        return a.keep(slot)\n    return a.wait()';
  assert.match(ask(judged, 2), /成立时是第4行起的进一步处理/);
  assert.doesNotMatch(ask(judged, 2), /keep|hold/);
  // A field outlives the path, and both sides may meet again behind the condition.
  assert.match(ask('if (a.open) {\n  this.state = 1;\n  return;\n} else {\n  this.state = 2;\n  return;\n}', 1), /「this\.state = 1」，不成立时是「this\.state = 2」/);
  assert.match(ask('if a.open:\n    slot = 1\nelse:\n    slot = 2\nboard.keep(slot)', 1), /「slot = 1」，不成立时是「slot = 2」/);
  // What happens on the way counts, in whatever form it is written, and only the bare name coming back adds nothing.
  for (const [body, seen] of [['const box = pick(p);\n    ship(...box);\n    return true;', 'ship\\(\\.\\.\\.box\\)'],
    ['const label = red(p);\n    printLabel(label);\n    return true;', 'printLabel\\(label\\)'],
    ['const code = 7;\n    suspend(p.card);\n    return code;', 'suspend\\(p\\.card\\)'],
    ['const free = paid(p);\n    return !free;', 'return !free'],
    // A log line is the outcome only when nothing else happens, and taking several values apart is a step.
    ['const why = reason(p);\n    console.warn(why);\n    block(p);\n    return;', 'block\\(p\\)'],
    ['const { fee, limit } = rules(p);\n    suspend(p.card, fee);\n    return true;', 'suspend\\(p\\.card, fee\\)'],
    ['const base = daily(p);\n    const due: number = base * 2;\n    return charge(due);', 'return charge\\(due\\)'],
    ['let due = daily(p);\n    due += p.fee;\n    charge(due);\n    return true;', 'charge\\(due\\)'],
    ['const base = daily(p);\n    const due = p.exempt ? 0 : base;\n    return charge(due);', '第4行起的进一步处理']]) {
    assert.match(ask(`function f(p) {\n  if (p.rush) {\n    ${body}\n  }\n  return plain(p);\n}`, 2), new RegExp('成立时是「?' + seen), body);
  }
  // A question says no more than what is written: only the value, or both. Behind an early exit nothing else is asked for.
  const boxed = 'def pack(p):\n    if p.fragile:\n        box = pick("padded")\n        send(box, "by-hand")\n    else:\n        crate = pick("plain")\n        send(crate, "by-belt")';
  assert.match(ask(boxed, 2, '包裹一律用 padded 箱，另有 plain 箱。'), /取值已见于稿句，条件按字面未见/);
  assert.match(ask(boxed, 2, 'fragile 的用 padded 箱，其余用 plain 箱。'), /条件和取值已见于稿句/);
  assert.equal(ask(boxed, 2, 'fragile 的走 by-hand，其余走 by-belt。'), undefined);
  assert.equal(ask('def f(a):\n    if a.banned:\n        why = lookup(a)\n        return deny(why)\n    seat = find(a)\n    escort(a, seat)', 2, 'banned 时用 lookup 取原因并 deny。'), undefined);
});

test('a name counts as deciding only where something is decided by it', async () => {
  const f = open({ 'a.md': '# 甲\n' }, '甲');
  const { roles } = await f.load('knowledge/reconstruction/source-distinctions');
  const at = (text, prose = false, name = 'tray_dried') => {
    const lines = text.split('\n');
    const role = roles(lines, prose);
    return lines.flatMap((line, i) => line.includes(name) ? [role(i, name) ?? '-'] : []).join('');
  };
  for (const text of ["return m.kind === 'tray_dried' ? water(m) : skip(m);", "if (m.open &&\n    m.kind === 'tray_dried') {\n  water(m);\n}",
    "const dry = rows.filter(row => row.kind === 'tray_dried');", "on({ 'tray_dried': water });", 'case TRAY_DRIED => water(m)']) {
    assert.match(at(text, false, /TRAY/.test(text) ? 'TRAY_DRIED' : 'tray_dried'), /!/, text);
  }
  for (const text of ['tray_dried: 12', '{ "tray_dried": 12, "note": "ok" }', "last: 'tray_dried'", "send({ kind: 'tray_dried', at: now });", "if (log.enabled) log.info('tray_dried');"]) {
    assert.equal(at(text), '-', text);
  }
  assert.equal(at('3月2日 tray_dried 未处理，明日再看。', true), '-');
  assert.equal(at('收到 tray_dried 后不得移动苗盘。', true), '~');
  assert.equal(at('收到 tray_dried 以后，未登记的苗盘一律留在原位，最多保留三天。', true), '~');
});
