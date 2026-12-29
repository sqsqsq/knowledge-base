import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const goal = '说明展位申请怎样受理和放行';
const files = {
  'booth.py': "def accept(request, hall):\n    if request.sealed:\n        return 'RETURNED'\n    if hall.closed:\n        return 'WAITING'\n    hall.reserve_booth(request)\n    return 'OPEN'\n",
  'release.py': "def release(request, guard):\n    if request.unpaid:\n        guard.hold(request)\n        return 'HELD'\n    return guard.hall.reserve_booth(request)\n",
  'hall.md': '# 展位\n\n展位申请由会务台登记。\n',
};
const head = { type: 'BusinessObject', name: '展位', kind: 'implementation' };
const first = '## 登记\n展位申请由会务台登记。\n依据 hall.md#L1-L3\n\n## 受理\n封存的申请退回并返回 RETURNED，否则预留展位并返回 OPEN。\n依据 booth.py#L1-L7\n';
const lines = body => (body.unwritten?.conditions ?? []).map(row => row.at);

test('a draft about to be handed over is compared once with what its originals still say', () => {
  const f = open(files, goal);
  assert.equal(f.write(head, first).body.result, 'saved');
  const before = f.run(['review', f.task, '--summary']);
  assert.deepEqual(lines(before), ['booth.py#L4-L4'], JSON.stringify(before.unwritten));
  assert.equal(before.writeRevision, f.at(), 'looking changes nothing');

  const ready = f.call(['prepare', f.task, '--summary']);
  const { unwritten, next, recap, patch } = ready.body;
  assert.ok(patch, ready.raw);
  assert.deepEqual(unwritten.conditions, [{ at: 'booth.py#L4-L4', when: 'hall.closed', then: "return 'WAITING'", else: 'hall.reserve_booth(request)',
    said: '封存的申请退回并返回 RETURNED，否则预留展位并返回 OPEN。' }]);
  assert.deepEqual(unwritten.uncited.map(row => [row.at, row.shared]), [['release.py#L2-L2', 'reserve_booth']], JSON.stringify(unwritten));
  assert.match(next, /unwritten/);
  assert.equal(recap?.next ?? next, next);
  assert.match(ready.note, /1 处按字面未见于现稿的条件.*1 份没有结论引用的相关原件/);
  // Asking again about the same draft gives the same answer.
  assert.deepEqual(f.run(['prepare', f.task, '--summary']).unwritten, unwritten);

  // A place that was shown and left as it is does not come back with the next version.
  const added = f.write({ target: '展位' }, '## 欠费\n欠费的申请由门卫扣留并返回 HELD，付清的放行。\n依据 release.py#L1-L5\n');
  assert.equal(added.body.result, 'saved', added.raw);
  const done = f.run(['prepare', f.task, '--summary']);
  assert.equal(done.unwritten, undefined, JSON.stringify(done.unwritten));
  assert.equal(done.next, '提交既有评审流程');
});

test('a rewritten formal statement is held against its originals like a new one', () => {
  const f = open(files, goal);
  f.write(head, first);
  f.adopt();
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-'], '把展位受理改写得好读一些').task;
  const { records } = f.run(['review', f.task, '--section', '/writeReferences', '--page-size', '50']).review;
  const claim = records.map(row => row.value).find(row => row.kind === 'claim' && /RETURNED/.test(JSON.stringify(row)));
  assert.ok(claim, JSON.stringify(records.map(row => row.value).filter(row => row.kind !== 'evidence')));
  const saved = f.write({ replace: claim.ref, reason: '先说结果' }, '## 受理\n预留展位并返回 OPEN。申请已封存时退回并返回 RETURNED。\n依据 booth.py#L1-L7\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  assert.match(saved.body.reviewHint?.question ?? '', /WAITING/, saved.raw.slice(0, 1500));
  const { unwritten } = f.run(['prepare', f.task, '--summary']);
  assert.deepEqual(unwritten?.conditions?.map(row => row.at), ['booth.py#L4-L4'], JSON.stringify(unwritten));
});

test('a short preparation keeps its identity, and suggestions can be turned off', () => {
  const f = open(files, goal);
  f.write(head, first);
  const short = f.run(['prepare', f.task, '--summary']);
  const full = f.run(['prepare', f.task]);
  assert.deepEqual([short.key, short.patch, short.base, short.gapCount], [full.key, full.patch, full.base, full.gaps.length]);
  assert.equal(short.changes.added, full.changes.added.length);
  assert.equal(short.preview, undefined);
  assert.ok(full.preview);
  const quiet = f.call(['prepare', f.task, '--summary'], undefined, { KB_USE_CHECK_SUGGESTIONS: '0' });
  assert.deepEqual([quiet.body.unwritten, quiet.body.next, quiet.note], [undefined, '提交既有评审流程', '']);
});

const full = '## 登记\n展位申请由会务台登记。\n依据 hall.md#L1-L3\n\n## 受理\n封存的申请退回并返回 RETURNED。会场 closed 时等待并返回 WAITING。其余预留展位并返回 OPEN。\n依据 booth.py#L1-L7\n';
const claimLike = (f, pattern) => f.run(['review', f.task, '--section', '/writeReferences', '--page-size', '50']).review.records
  .map(row => row.value).find(row => row.kind === 'claim' && pattern.test(JSON.stringify(row)));

test('formal wording counts as written until the author replaces it', () => {
  const f = open({ ...files, 'notice.md': '# 通知\n\n会场关闭当天张贴公告，reserve_booth 照常登记。\n' }, goal);
  f.write(head, full);
  assert.equal(f.run(['review', f.task, '--summary']).unwritten?.conditions, undefined);
  f.adopt();
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-'], '把展位受理改写得好读一些').task;
  // A new sentence over other lines of the same original, and one that shares only a name with it.
  f.write({ target: '展位' }, '## 预留\n其余申请由 reserve_booth 预留展位。\n依据 booth.py#L6-L7\n\n## 公告\n会场关闭当天张贴公告，reserve_booth 照常登记。\n依据 notice.md#L1-L3\n');
  const kept = f.run(['review', f.task, '--summary']).unwritten;
  assert.equal(kept?.conditions, undefined, JSON.stringify(kept));
  assert.deepEqual(kept.uncited.map(row => row.at), ['release.py#L2-L2']);
  const saved = f.write({ replace: claimLike(f, /RETURNED/).ref, reason: '精简' }, '## 受理\n封存的申请退回并返回 RETURNED，其余预留展位并返回 OPEN。\n依据 booth.py#L1-L7\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  assert.deepEqual(lines(f.run(['prepare', f.task, '--summary'])), ['booth.py#L4-L4']);
});

test('formal wording covers the original it came from, in its own words only', () => {
  // One commit is the version of every file in it, and the names of record fields are not anyone's wording.
  const f = open({ 'hall.md': files['hall.md'], 'booth.py': "def accept(request, hall):\n    if hall.closed:\n        return 'WAITING'\n    hall.reserve_booth(request)\n    return 'OPEN'\n",
    'refund.py': "def refund(request, hall):\n    if hall.closed:\n        return 'WAITING'\n    hall.pay_back(request)\n    return 'REFUNDED'\n",
    'letter.py': "def post(letter, desk):\n    if letter.kind == 'gift':\n        return 'FREE'\n    desk.enroll(letter)\n    return 'POSTED'\n" }, goal, { kind: 'git' });
  f.write(head, '## 登记\n展位申请由会务台登记。\n依据 hall.md#L1-L3\n\n## 受理\n会场 closed 时返回 WAITING，其余 reserve_booth 并返回 OPEN。\n依据 booth.py#L1-L5\n\n## 信件\n信件由 enroll 登记后返回 POSTED。\n依据 letter.py#L1-L5\n');
  f.adopt();
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', f.task], '补充退款').task;
  f.write({ target: '展位' }, '## 退款\n退款经 pay_back 退回并返回 REFUNDED。\n依据 refund.py#L1-L5\n\n## 预留\n其余申请由 reserve_booth 预留展位，信件照常 enroll。\n依据 booth.py#L4-L5、letter.py#L4-L5\n');
  const { unwritten } = f.run(['review', f.task, '--summary']);
  assert.deepEqual(lines({ unwritten }).sort(), ['letter.py#L2-L2', 'refund.py#L2-L2'], JSON.stringify(unwritten));
});

test('equal conditions stay apart, and one that was written and lost again comes back', () => {
  const step = (name, yes, no) => `def ${name}(request, hall):\n    if request.paid:\n        hall.${yes}(request)\n    else:\n        hall.${no}(request)\n    return '${name.toUpperCase()}'\n\n\n`;
  const f = open({ 'hall.md': files['hall.md'], 'booth.py': step('cancel', 'refund', 'void') + step('move', 'swap', 'freeze') + step('extend', 'prolong', 'invoice') + step('split', 'divide', 'refuse') }, goal);
  f.write(head, '## 登记\n展位申请由会务台登记，改期由会务台处理。\n依据 hall.md#L1-L3、booth.py#L1-L30\n');
  const shown = lines(f.run(['prepare', f.task, '--summary']));
  assert.equal(shown.length, 3);
  f.write({ target: '展位' }, '## 说明\n会务台每天汇总一次登记。\n依据 hall.md#L1-L3\n');
  const rest = lines(f.run(['prepare', f.task, '--summary']));
  assert.deepEqual([...shown, ...rest].sort(), ['booth.py#L10-L10', 'booth.py#L18-L18', 'booth.py#L2-L2', 'booth.py#L26-L26']);
  f.write({ target: '展位' }, '## 取消\n已付 paid 的申请 refund，未付的 void。\n依据 booth.py#L1-L6\n');
  assert.deepEqual(lines(f.run(['prepare', f.task, '--summary'])), []);
  f.write({ replace: claimLike(f, /refund/).ref, reason: '精简' }, '## 取消\n取消另行处理。\n依据 booth.py#L1-L6\n');
  assert.deepEqual(lines(f.run(['prepare', f.task, '--summary'])), ['booth.py#L2-L2']);
  // Writing it again and losing it again is noticed even when nothing was prepared in between.
  f.write({ replace: claimLike(f, /取消另行/).ref, reason: '补写' }, '## 取消\n已付 paid 的申请 refund，未付的 void。\n依据 booth.py#L1-L6\n');
  f.write({ replace: claimLike(f, /refund/).ref, reason: '精简' }, '## 取消\n取消照旧另行处理。\n依据 booth.py#L1-L6\n');
  assert.deepEqual(lines(f.run(['prepare', f.task, '--summary'])), ['booth.py#L2-L2']);
});

test('what was not compared is said, and only code-shaped tests are left out', () => {
  // A name found in a quarter of all originals says little, so a few unrelated ones stand beside these.
  const others = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`log/day${i}.md`, `# 第${i}天\n\n无事。\n`]));
  const f = open({ ...files, ...others, 'ledger.csv': 'a,1\n'.repeat(150_000), 'specs/booth-spec.md': '# 制度\n\n欠费未结清时不得执行 reserve_booth，会务台另行批准的除外。\n',
    'tests/booth_case.py': "def check(request, hall):\n    if request.unpaid:\n        hall.reserve_booth(request)\n    else:\n        hall.skip(request)\n" }, goal);
  f.write(head, full + '\n## 台账\n台账按行记录号码。\n依据 ledger.csv#L1-L3\n');
  const ready = f.run(['prepare', f.task, '--summary']);
  assert.equal(ready.unwritten.unchecked, 1, JSON.stringify(ready.unwritten));
  assert.match(ready.unwritten.note, /1 份已引用原件.*没有对照完整/);
  assert.deepEqual(ready.unwritten.uncited.map(row => row.at).sort(), ['release.py#L2-L2', 'specs/booth-spec.md#L3-L3']);
});

test('looking writes nothing, and a managed review of a successor keeps its result', async () => {
  const f = open(files, goal);
  f.write(head, '## 登记\n展位申请由会务台登记。\n依据 hall.md#L1-L3\n');
  const { assembleManagedWorkspace } = await f.load('api/managed-workspace');
  const raw = async () => ({ status: 'raw', reason: 'inactive' });
  const managed = assembleManagedWorkspace(f.workspace, undefined, { select: raw, recheck: raw }, { conventionWorkspaceV: 1, grant: () => ({ actor: 'writer', scope: 'bench' }) });
  const previous = f.task;
  f.adopt();
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', previous], '补充展位受理').task;
  f.write({ target: claimLike(f, /./) && '展位' }, first.slice(first.indexOf('## 受理')));
  const db = new DatabaseSync(join(f.workspace, '.kb', 'tasks.sqlite'));
  try {
    db.exec('DELETE FROM scan_keys; DELETE FROM scan_key_pages');
    const reviewed = await managed.run(['review', f.task, '--summary']);
    assert.equal(reviewed.result, 'needs_more', JSON.stringify(reviewed));
    assert.deepEqual(lines(reviewed), ['booth.py#L4-L4']);
    assert.match(reviewed.unwritten.note, /反查尚未建完/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM scan_keys').get().n, 0);
  } finally { db.close(); }
});

test('wording is compared by what it limits, not by spacing or by where it stands', async () => {
  const f = open(files, goal);
  const { missing, openDistinctions } = await f.load('knowledge/reconstruction/source-distinctions');
  const reply = '保管处应当在五个工作日内答复，分管副馆长批准。';
  const near = '船厂档案由保管处审核、分管副馆长批准。\n';
  assert.deepEqual(missing(reply, near + '原规定五个工作日内答复，后改为三个工作日。'), ['五个工作日'], 'the same period in a sentence that names nobody is left for the author to judge');
  assert.deepEqual(missing(reply, near + '寄存满五个工作日的退回。'), ['五个工作日'], 'another use of the same amount does not count');
  assert.deepEqual(missing(reply, '船厂档案由保管处审核、分管副馆长批准。答复期另计，为五个工作日。\n寄存满三个月的退回。'), [], 'a later sentence of the same statement counts');
  assert.deepEqual(missing('1985 年至 1999 年形成 26 000 卷，次日 6:00 封存。', '1985年至1999年形成26000卷，次日 06:00 封存。'), []);
  const text = ['2024 年 3 月 5 日', '时间：2024 年 3 月 14 日 14:00，地点：会务台。', '会务台问，欠费的申请能不能直接按登记顺序退回？', '展位申请由会务台登记，供新到岗人员熟悉工作使用。', '欠费的申请由会务台退回，满三天的除外，按登记顺序处理。'];
  const draft = '欠费的申请由会务台退回，按登记顺序处理。展位申请由会务台登记工作。2024年3月会务台地点。';
  assert.equal(openDistinctions(text, [draft], true).open[0].line, 4, JSON.stringify(openDistinctions(text, [draft], true).open));
  const first = (row, said) => openDistinctions([row], [said], true).open[0];
  assert.deepEqual([['逾期 30 日，注销。', '逾期的注销。'], ['押金 500 元/人。', '押金 300 元/人。'], ['报名截止：3 月 14 日 17:00，逾期不予受理。', '报名截止后逾期受理。'],
    ['展台功能不能对外开放使用。', '展台功能对外开放使用。'], ['保管处应当在五个工作日内答复，由馆长批准。', '保管处答复，由馆长批准。\n修缮单位应当在五个工作日内清理。']]
    .filter(([row, said]) => !(first(row, said)?.score >= 60)), [], 'a lost limit or measure is never put last');
  // A rule that is absent as a whole counts once most of its original is written. Before that the citation was merely wide.
  const rules = ['申请由会务台登记后当天答复。', '欠费的申请由会务台退回并说明原因。', '展位由值班长按先后顺序安排。', '期限最后一日逢闭馆的，顺延到下一个开馆日。', '| 印制登记表 | 会务台 | 8 月 15 日 |'];
  const most = '申请由会务台登记后当天答复。欠费的申请由会务台退回并说明原因。展位由值班长按先后顺序安排。';
  const listed = draft => openDistinctions(rules, [draft], true).open.filter(row => row.score >= 40).map(row => row.line);
  assert.deepEqual([listed(most), listed(rules[0])], [[3], []]);
});

test('originals that differ only in what comes of a kept value are told apart on every way out', () => {
  const seen = ['return None', 'return board.at_row(row_no, card)', 'return board.scan_up(row_no, card)'].map(last => {
    const f = open({ 'locker.py': `def assign(card, board):\n    if card.staff:\n        row = card.floor + 2\n        return board.nearest(row)\n    row_no = min(card.row, board.rows)\n    ${last}\n` }, '说明储物柜怎样分配');
    const saved = f.write({ ...head, name: 'assign' }, '## 分配\n储物柜按身份分配，读者会拿到合适的柜子。\n依据 locker.py#L1-L6\n').body;
    assert.equal(saved.result, 'saved');
    const looked = f.run(['review', f.task, '--summary']);
    const ready = f.run(['prepare', f.task, '--summary']);
    for (const body of [saved.reviewHint, looked.unwritten, ready.unwritten]) assert.ok(JSON.stringify(body).includes(last), last + JSON.stringify(body));
    // Both values are taken over, the results are not. That remainder is raised once more, then left to the author.
    const replace = saved.items.find(row => row.id === '分配').ref;
    const values = 'card.staff 成立时取 row = card.floor + 2，不成立时取 row_no = min(card.row, board.rows)。';
    const again = f.write({ replace, reason: '写明取值' }, `## 分配\n${values}两类读者都会拿到下一个空柜。\n依据 locker.py#L1-L6\n`).body;
    assert.equal(again.result, 'saved');
    assert.match(again.reviewHint?.question ?? '', /6行/, JSON.stringify(again.reviewHint));
    const open_ = f.run(['prepare', f.task, '--summary']);
    assert.deepEqual(lines(open_), ['locker.py#L2-L2']);
    assert.ok(open_.unwritten.conditions[0].else.includes(last));
    const quiet = f.write({ replace: again.items.find(row => row.id === '分配').ref, reason: '换个说法' }, `## 分配\n${values}两类读者都能拿到空柜。\n依据 locker.py#L1-L6\n`).body;
    assert.equal(quiet.reviewHint, undefined, JSON.stringify(quiet.reviewHint));
    assert.equal(f.run(['prepare', f.task, '--summary']).unwritten, undefined);
    return JSON.stringify([saved.reviewHint.question, ready.unwritten.conditions, again.reviewHint.question]);
  });
  assert.equal(new Set(seen).size, 3);
});

test('repeated mentions never push out the original that decides by a name', () => {
  const uncited = (more, text = '前台受理后直接放行。') => {
    const f = open({ 'front.py': "def take_parcel(parcel):\n    return bus.emit('parcel_ready', parcel)\n",
      'porter.py': "def on_message(message):\n    if message.kind == 'parcel_ready':\n        return 'WAIT_FOR_GUARD'\n    return 'HAND_OVER'\n", ...more }, '说明前台怎样放行包裹');
    const saved = f.write({ ...head, name: 'take_parcel' }, `## 放行\n${text}\n依据 front.py#L1-L2\n`);
    assert.equal(saved.body.result, 'saved', saved.raw);
    const ready = f.run(['prepare', f.task, '--summary']);
    return { hint: saved.body.reviewHint?.site, rows: (ready.unwritten?.uncited ?? []).map(row => row.at), note: ready.unwritten?.note ?? '' };
  };
  const notes = (count, line, dir = 'a-notes') => Object.fromEntries(Array.from({ length: 14 }, (_, i) =>
    [`${dir}/${i}.md`, i < count ? line(i) : `Weekly log ${i} moved the shelf list.\n`]));
  const mention = i => `Weekly log ${i} moved helper parcel_ready.\n`;
  for (const count of [0, 4, 14]) {
    const { hint, rows } = uncited(notes(count, mention, count === 4 ? 'z-notes' : 'a-notes'));
    assert.deepEqual([hint, rows], ['porter.py:2', ['porter.py#L2-L2']], String(count));
  }
  // Records that carry it as a value are mentions too, and a name found everywhere stays behind one that is not.
  assert.deepEqual(uncited(notes(14, i => `- name: parcel_ready\n  at: 0${i % 9}:00\n`)).rows, ['porter.py#L2-L2']);
  const common = { ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`ui/p${i}.py`, `def page${i}(parcel):\n    return render(parcel)\n`])),
    ...Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`misc/t${i}.py`, `def tool${i}(parcel, box):\n    if parcel.${'abcd'[i]}:\n        box.color(${i + 3})\n    else:\n        box.paint(${i + 5})\n`])) };
  assert.equal(uncited(common).hint, 'porter.py:2');
  // A second original that decides by the name is named too, and so is a written protocol. A plain namesake is not.
  const several = uncited({ ...notes(14, mention), 'night.py': "def at_night(message):\n    if message.kind == 'parcel_ready':\n        return 'KEEP_LOCKED'\n    return None\n" }).rows;
  assert.deepEqual(several.toSorted(), ['night.py#L2-L2', 'porter.py#L2-L2']);
  const written = uncited({ ...notes(14, mention), 'porter.py': '', 'rules.md': '# 口径\n\n收到 parcel_ready 以后，未登记的包裹不得交出。\n' }).rows;
  assert.deepEqual(written, ['rules.md#L3-L3']);
  // Names that only recur lead nowhere, and a name that decides everywhere is said to be unchecked.
  assert.deepEqual(uncited({ ...notes(14, mention), 'porter.py': 'def close():\n    return 1\n' }).rows, []);
  const everywhere = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`desk${i}.py`, `def f${i}(m):\n    if m.kind == 'parcel_ready':\n        return ${i}\n    return None\n`]));
  assert.match(uncited({ ...everywhere, 'dock.py': "def dock(cart):\n    bus.emit('cart_full', cart)\n", 'yard.py': "def yard(m):\n    if m.kind == 'cart_full':\n        return 'STOP'\n    return None\n" }).note, /^$|parcel_ready 在多份原件中参与判断/);
});
