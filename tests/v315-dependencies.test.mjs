import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importKit, open } from './fixtures/v311/author.mjs';

const { mappedRows } = await importKit('knowledge/reconstruction/source-mappings');

const goal = '请把样书外借的现行做法查清楚，整理成知识给前台同事使用。';
const head = { type: 'Capability', name: 'lendSample', kind: 'implementation' };

// Three finished actions, each with its check, its choice and what is done with the choice.
const finished = [0, 1, 2].map(n => ({
  files: {
    [`flow${n}.py`]: `from pick${n} import choose_rack${n}
def arrange${n}(order, desk):
    grant = desk.grant(order.id)
    if grant is None:
        return 'ASK'
    rack = choose_rack${n}(order)
    if rack is None:
        return 'WAIT'
    return desk.assign(order, rack.id, rack.floor)
`,
    [`pick${n}.py`]: `def choose_rack${n}(order):
    racks = [r for r in order.racks if r.free]
    if racks:
        return min(racks, key=lambda r: r.level)
    return None
`,
  },
  text: `## 上架${n}\narrange${n} 从 desk.grant 得到 grant 是 None 时返回 ASK，其他取 choose_rack${n} 的结果，即 free 的里面 level 最小的，没有时为 None。没有结果时返回 WAIT，有结果时把 id 和 floor 交给 desk.assign。\n依据 flow${n}.py#L1-L9\n依据 pick${n}.py#L1-L5\n\n`,
}));
const lending = callee => ({
  'counter.mjs': `import {${callee}} from './ledger.mjs'
export async function lendSample(slip, desk) {
  const card = await desk.cards.find(slip.card)
  if (card.frozen) return 'REFUSE'
  const sent = await desk.gate.release(slip.copy)
  if (sent !== 'OUT') return desk.cards.note(slip, 'STUCK')
  return ${callee}(slip, desk)
}
`,
});
const ledger = callee => ({
  'ledger.mjs': `export async function ${callee}(slip, desk) {
  return await desk.books.run(async () => {
  const row = await desk.books.load(slip.copy)
  if (row.closed) return 'ALREADY'
  if (row.edition !== slip.edition) return 'RECHECK'
  await desk.books.link(slip.copy, row.receipt)
  return 'DONE'
  })
}
`,
});
const lent = callee => `## 外借\nlendSample 先取 card，card.frozen 时返回 REFUSE。desk.gate.release 没有返回 OUT 时记为 STUCK，返回 OUT 时返回 ${callee} 的结果。\n依据 counter.mjs#L1-L8\n\n`;
const merge = (...rows) => Object.assign({}, ...rows);
const batch = finished.map(row => row.text).join('');
const others = merge(...finished.map(row => row.files));

function steps(author, body, first = head) {
  const saved = author.write(first, body);
  assert.equal(saved.body.result, 'saved', saved.raw);
  return { saved: saved.body, review: author.run(['review', author.task, '--summary']), prepared: author.run(['prepare', author.task, '--summary']) };
}
function prepared(author, body, first = head) {
  const saved = author.write(first, body);
  assert.equal(saved.body.result, 'saved', saved.raw);
  return author.run(['prepare', author.task, '--summary']);
}
const originals = reply => (reply.useCheck.items ?? []).flatMap(item => item.after?.excerpts ?? []).map(row => row.original ?? '').join('\n');
const probed = reply => (reply.useCheck.items ?? []).flatMap(item => item.probe?.sites ?? []).map(site => site.path);

for (const [title, callee, body] of [
  ['after', 'settle', batch + lent('settle')], ['before', 'settle', lent('settle') + batch], ['another spelling', 'settleLoan', batch + lent('settleLoan')],
]) test(`an action written with three finished ones still reaches the implementation nobody opened (${title})`, () => {
  const author = open(merge(lending(callee), ledger(callee), others), goal);
  for (const [step, reply] of Object.entries(steps(author, body))) {
    assert.match(originals(reply), /ALREADY[\s\S]*RECHECK/u, step);
    assert.ok(probed(reply).includes('ledger.mjs'), step);
  }
});

test('once the author has used it, the finished comparison is back and the neighbour is kept', () => {
  const author = open(merge(lending('settle'), ledger('settle'), others), goal);
  const { saved } = steps(author, batch + lent('settle'));
  const { ref } = saved.items.find(row => row.id === '外借');
  const neighbour = 'card.frozen 时返回 REFUSE';
  const fixed = steps(author, `## 外借\nlendSample 先取 card，${neighbour}。desk.gate.release 没有返回 OUT 时记为 STUCK，返回 OUT 时由 settle 登记：row.closed 时返回 ALREADY，row.edition 与 slip.edition 不同时返回 RECHECK，其余关联 receipt 后返回 DONE。\n依据 counter.mjs#L1-L8\n依据 ledger.mjs#L1-L9\n`, { replace: ref, reason: '补上登记后的两种结果' });
  assert.ok(!probed(fixed.prepared).includes('ledger.mjs'), JSON.stringify(probed(fixed.prepared)));
  const read = JSON.stringify(author.run(['try-read', author.task, '--request-file', '-'], { op: 'ask', requestId: 'again', questions: [{ id: 'q', question: 'lendSample', role: '前台', purpose: 'explain' }] }));
  assert.match(read, /RECHECK/u);
  assert.ok(read.includes(neighbour));
});

test('a finished action whose choice nobody opened keeps its place, and of two missing implementations the plainly named one comes first', () => {
  const unread = finished.map(row => row.text.replace(/依据 pick.*\n/u, '')).join('');
  assert.ok(probed(prepared(open(merge(lending('settle'), ledger('settle'), others), goal), unread + lent('settle'))).some(path => /^flow\d\.py$/u.test(path)));
  const rename = (rows, from, to) => Object.fromEntries(Object.entries(rows).map(([path, text]) => [path.replace(from, to), text.replaceAll(from, to)]));
  const back = merge(rename(rename(lending('closeReturnedLoan'), 'counter', 'aisle'), 'ledger', 'edition'), rename(ledger('closeReturnedLoan'), 'ledger', 'edition'));
  const returned = lent('closeReturnedLoan').replace('外借', '归还').replace('counter', 'aisle');
  const paths = probed(prepared(open(merge(lending('settle'), ledger('settle'), back, others), goal), batch + returned + lent('settle')));
  assert.ok(paths.includes('ledger.mjs'), paths.join());
});

test('an import counts only when it leads to that very file', async () => {
  const { takesFrom } = await importKit('knowledge/reconstruction/source-relation-terms');
  for (const [text, path, other, want] of [
    ["import { settle } from './ledger.mjs'", 'desk/counter.mjs', 'desk/ledger.mjs', true],
    ["import {\n  print,\n  settle,\n} from '../books/ledger'", 'desk/counter.ts', 'books/ledger.ts', true],
    ["import { settle } from '../books'", 'desk/counter.ts', 'books/index.ts', true],
    ["import { settle } from '@/books/ledger'", 'src/desk/counter.ts', 'src/books/ledger.ts', true],
    ["const { settle } = require('./ledger')", 'counter.js', 'ledger.js', true],
    ["import { close as settle } from './ledger.mjs'", 'counter.mjs', 'ledger.mjs', false],
    ["import { settle } from 'ledger'", 'counter.mjs', 'ledger.mjs', false],
    ["import { settle } from './ledger.mjs'", 'counter.mjs', 'old/ledger.mjs', false],
    ['from ledger import settle', 'counter.py', 'ledger.py', true],
    ['from .books.ledger import (\n    print,  # aside\n    settle,\n)', 'desk/counter.py', 'desk/books/ledger.py', true],
    ['from app.ledger import settle', 'src/app/counter.py', 'src/app/ledger.py', true],
    ['from bank import settle', 'counter.py', 'tools/old/bank.py', false],
    ['from ledger import close as settle', 'counter.py', 'ledger.py', false],
    ['def lend(slip):\n    return settle(slip)', 'counter.py', 'ledger.py', false],
  ]) assert.equal(takesFrom(text, 'settle', path, other), want, text + ' → ' + other);
});

test('two definitions of the name, a name bound again and a missing one do not go ahead of what is known', () => {
  const twice = open(merge(lending('settle'), ledger('settle'), { 'archive.mjs': ledger('settle')['ledger.mjs'].replace('ALREADY', 'OLD') }, others), goal);
  const again = open(merge({ 'counter.mjs': lending('settle')['counter.mjs'].replace("  const card", '  const settle = desk.settle\n  const card') }, ledger('settle'), others), goal);
  const missing = open(merge(lending('settle'), others), goal);
  // The only definition of the name stands in a file the caller does not import from.
  const bought = open(merge({ 'counter.mjs': lending('settle')['counter.mjs'].replace('./ledger.mjs', 'bank-client') }, ledger('settle'), others), goal);
  const renamed = open(merge({ 'counter.mjs': lending('settle')['counter.mjs'].replace('{settle}', '{close as settle}') }, ledger('settle'), others), goal);
  // Handed in by the caller, although the same file defines one too.
  const handed = by => open(merge({ 'counter.mjs': lending('settle')['counter.mjs'].replace(/^import.*\n/u, '\n').replace('(slip, desk) {', `(slip, desk, ${by}) {`) + ledger('settle')['ledger.mjs'] }, others), goal);
  for (const [name, author, text] of [['twice', twice, lent('settle')], ['again', again, lent('settle').replace('L8', 'L9')], ['missing', missing, lent('settle')],
    ['bought', bought, lent('settle')], ['renamed', renamed, lent('settle')], ['handed in', handed('settle'), lent('settle')], ['handed in with others', handed('{ settle, print }'), lent('settle')]]) {
    // A saved draft was already followed by the shape of its call. Preparing has to find the import.
    const paths = probed(prepared(author, batch + text));
    assert.ok(paths.some(path => /^flow\d\.py$/u.test(path)), name);
    assert.ok(!paths.includes('ledger.mjs') && !paths.includes('archive.mjs'), name);
  }
});

const post = code => ({
  'front.py': `def accept(parcel):\n    notify("east_door", ${code}, parcel.uid)\n    return "KEPT"\n`,
  'shelf.mjs': "export const jobs = new Map([['backRoom', store]])\nexport function store(msg) {\n if (msg.fragile) return 'CHECK'\n return 'STORED'\n}\n",
});
const table = (...rows) => ({ 'routes.tsv': ['door\tkind\tjob', ...rows].join('\n') + '\n' });
const noted = code => `## 收件\naccept 收到后发出 east_door 的 ${code}，返回 KEPT。\n依据 front.py#L1-L3\n`;
const mapped = reply => (reply.useCheck.items ?? []).flatMap(item => item.after?.excerpts ?? []).filter(row => row.role === '尚未取材的对应行').map(row => row.original);
const place = { type: 'Capability', name: 'accept', kind: 'implementation' };

for (const [code, name] of [['"TAKE_IN"', 'TAKE_IN'], ['"731"', '731'], ['731', '731']]) {
  const right = `east_door\t${name}\tbackRoom`, other = 'east_door\t208\tcourtyard';
  test(`the row that carries both values of one call is shown wherever it stands (${code})`, () => {
    for (const rows of [[right, other], [other, right]]) {
      const { saved, review, prepared } = steps(open(merge(post(code), table(...rows)), goal), noted(name), place);
      for (const reply of [saved, review, prepared]) assert.deepEqual(mapped(reply), [right]);
      for (const reply of [review, prepared]) assert.deepEqual(reply.unwritten.uncited.map(({ at, text }) => [at, text]),
        [[`routes.tsv#L${rows.indexOf(right) + 2}-L${rows.indexOf(right) + 2}`, `door：east_door；kind：${name}；job：backRoom`]]);
    }
  });
}

test('values on different rows, another channel, a note and an example stay unlinked, and several takers are all named', () => {
  // One reply is enough to see that nothing is listed. Which steps list a row is settled above.
  const shown = (files, body = noted('TAKE_IN')) => prepared(open(files, goal), body, place);
  const values = post('"TAKE_IN"');
  assert.deepEqual(mapped(shown(merge(values, table('west_door\tTAKE_IN\tbackRoom', 'east_door\t208\tcourtyard')))), []);
  assert.deepEqual(mapped(shown(merge(values, table('# east_door\tTAKE_IN\tbackRoom', 'east_door\t208\tcourtyard')))), []);
  assert.deepEqual(mapped(shown(merge(values, { 'routes.md': '# 示例\n\n```\n| door | kind | job |\n| east_door | TAKE_IN | backRoom |\n```\n' }))), []);
  const apart = merge(values, { 'front.py': 'def accept(parcel):\n    notify("east_door", "GONE_OUT", parcel.uid)\n    notify("west_door", "TAKE_IN", parcel.uid)\n    return "KEPT"\n' });
  assert.deepEqual(mapped(shown(merge(apart, table('east_door\tTAKE_IN\tbackRoom')), noted('TAKE_IN').replace('L3', 'L4'))), []);
  // Two calls each have their own row. The row of one is not another taker for the other.
  const pair = merge(values, { 'front.py': 'def accept(parcel):\n    notify("east_door", "TAKE_IN", parcel.uid)\n    notify("east_door", "GONE_OUT", parcel.uid)\n    return "KEPT"\n' });
  const own = shown(merge(pair, table('east_door\tTAKE_IN\tbackRoom', 'east_door\tGONE_OUT\tcourtyard')), noted('TAKE_IN').replace('L3', 'L4'));
  assert.doesNotMatch(JSON.stringify(own.useCheck.items), /也相符/u);
  const both = shown(merge(values, table('east_door\tTAKE_IN\tbackRoom', 'east_door\tTAKE_IN\tcourtyard')));
  const { summary, after } = both.useCheck.items.find(item => item.after?.shared);
  assert.match(summary, /另有 1 行也相符/u);
  assert.match(JSON.stringify(after), /backRoom[\s\S]*courtyard/u);
});

test('a condition on the same values goes before the row, and a second listing does not push it out', () => {
  const clause = 'after_hours 时 east_door 不得发出 TAKE_IN，除非值班室已登记。';
  const policy = { 'policy.md': `# 东门办法\n\n${clause}\n\n| door | kind | job |\n|---|---|---|\n| east_door | TAKE_IN | backRoom |\n` };
  const { saved, prepared } = steps(open(merge(post('"TAKE_IN"'), policy), goal), noted('TAKE_IN'), place);
  assert.match(saved.reviewHint.site, /policy\.md:3/u);
  assert.deepEqual(prepared.unwritten.uncited.map(row => row.text), [clause, 'door：east_door；kind：TAKE_IN；job：backRoom']);
  const gate = { 'gate.py': 'def handle(msg):\n    if msg.kind == "TAKE_IN" and msg.door == "east_door" and msg.fragile:\n        return "HOLD"\n    return store(msg)\n' };
  const log = day => ({ [`logs/${day}.tsv`]: `time\tdoor\tkind\n${day}T08:00\teast_door\tTAKE_IN\n${day}T09:00\twest_door\tGONE\n` });
  const days = steps(open(merge(post('"TAKE_IN"'), gate, log('2024-01-01'), log('2024-01-02')), goal), noted('TAKE_IN'), place);
  assert.match(days.saved.reviewHint.site, /gate\.py:2/u);
});

test('the row is found where the names are common in a small library', () => {
  const checks = merge(...['gate', 'bill', 'yard', 'desk'].map(name => ({ [`${name}.py`]: `def ${name}(msg):\n    if msg.kind == "TAKE_IN" and msg.${name}_open:\n        return "HOLD_${name}"\n    return go(msg)\n` })));
  const found = prepared(open(merge(post('"TAKE_IN"'), checks, table('east_door\tTAKE_IN\tbackRoom')), goal), noted('TAKE_IN'), place);
  assert.equal(found.unwritten.uncited[0].at, 'routes.tsv#L2-L2');
  // Two conditions on the same pair do not use up both places.
  const both = merge(...['gate', 'bill'].map(name => ({ [`${name}.py`]: `def ${name}(msg):\n    if msg.kind == "TAKE_IN" and msg.door == "east_door" and msg.${name}_open:\n        return "HOLD_${name}"\n    return go(msg)\n` })));
  const beside = prepared(open(merge(post('"TAKE_IN"'), both, table('east_door\tTAKE_IN\tbackRoom')), goal), noted('TAKE_IN'), place);
  assert.match(beside.reviewHint.site, /\.py:2/u);
  assert.ok(beside.unwritten.uncited.some(row => row.at === 'routes.tsv#L2-L2'), JSON.stringify(beside.unwritten));
});

test('what counts as a table, its header and a call', () => {
  const call = ['def accept(parcel):', '    notify("east_door", "TAKE_IN", parcel.uid)'];
  const read = (rows, own = call) => mappedRows([{ path: 'front.py', line: 1, lines: own }])(rows).map(({ rows: [first], lines }) => [lines.map(line => line + 1).join(), first.cells.map(cell => cell.column).join()]);
  const row = 'east_door\tTAKE_IN\tbackRoom', others = 'west_door\tGONE\tyard', head = 'door\tkind\tjob';
  assert.deepEqual(read([head, row, others]), [['2', 'door,kind,job']]);
  assert.deepEqual(read([head, others, '', '# 东门', row]), [['5', 'door,kind,job']], 'a gap or a note keeps the header');
  assert.deepEqual(read([head + '\tnote', others + '\tx', 'north_door\tOUT\tshed', row, 'south_door\tIN\tattic']), [['4', 'door,kind,job']], 'a line without its empty last cell');
  assert.deepEqual(read([row, others]), [['1', ',,']], 'no header is claimed when the first line is one of the rows');
  assert.deepEqual(read([head, row]), [['2', ',,']], 'one row below says too little about the first line');
  assert.deepEqual(read(['| door | kind | job |', '|---|---|---|', '| a\\|b | x | y |', '| east_door | TAKE_IN | a\\|b |']), [['4', 'door,kind,job']]);
  assert.deepEqual(read(['| east_door | TAKE_IN | backRoom |', '|---|---|---|', '| west_door | GONE | yard |']), [], 'a header is not a row');
  assert.deepEqual(read(['````', '```', '| door | kind |', '|---|---|', '| east_door | TAKE_IN |', '```', '````']), [], 'a fence within a longer one');
  assert.deepEqual(read([head, row], ['def accept(east_door, TAKE_IN):', '    return go()']), [], 'what a definition takes in is not passed on');
  assert.deepEqual(read([head, row], ['switch (kind) {', '  case "east_door": {', '    go("TAKE_IN")', '  }', '}']), [], 'a branch is not one call');
  assert.deepEqual(read([head, row], ['notify("east_door", parcel /* "TAKE_IN" */)']), [], 'a note within the line');
  const many = mappedRows([{ path: 'front.py', line: 1, lines: Array.from({ length: 400 }, (_, n) => `notify("east_door", "TAKE_IN", item_${n}.uid)`) }])([head, ...Array.from({ length: 4000 }, () => row)]);
  assert.deepEqual([many.length, many[0].rows.length, many[0].lines.length], [1, 3, 4000], 'calls that pass the same values are looked up once');
});

test('a row the author has cited is not asked about again', () => {
  const author = open(merge(post('"TAKE_IN"'), table('east_door\t208\tcourtyard', 'east_door\tTAKE_IN\tbackRoom')), goal);
  const { prepared } = steps(author, `## 收件\naccept 收到后发出 east_door 的 TAKE_IN，返回 KEPT，路由表把它交给 backRoom。\n依据 front.py#L1-L3\n依据 routes.tsv#L1-L3\n`, place);
  assert.deepEqual(mapped(prepared), []);
  // Citing one of the rows that agree settles which of them is meant.
  const versions = open(merge(post('"TAKE_IN"'), { 'routes.tsv': 'door\tkind\tver\tjob\neast_door\tTAKE_IN\t1\tbackRoom\neast_door\tTAKE_IN\t2\tcourtyard\n' }), goal);
  const chosen = steps(versions, `## 收件\naccept 收到后发出 east_door 的 TAKE_IN，返回 KEPT，现行版本 2 交给 courtyard。\n依据 front.py#L1-L3\n依据 routes.tsv#L3-L3\n`, place);
  for (const reply of [chosen.saved, chosen.review, chosen.prepared]) assert.deepEqual(mapped(reply), []);
});

test('conditions left out of the list take no room from the sentences beside those in it', () => {
  const rows = Array.from({ length: 18 }, (_, index) => {
    const n = String(index + 1).padStart(2, '0');
    return { n, path: `rooms/room_${n}.py`, said: `第${n}号房核对 key。`, text: `def check_room_${n}(key, bag):\n    if key.after_hours and key.warden_confirmed:\n        return "SEND_LATE_ENTRY_CONFIRMATION_TO_THE_DUTY_OFFICE"\n    return "DENY_LATE_ENTRY_CONFIRMATION_AND_FOLLOW_NORMAL_RULE"\n` };
  });
  const files = Object.fromEntries(rows.map(row => [row.path, row.text]));
  const listed = given => {
    const author = open(files, '整理房间核验办法。');
    const { prepared, review } = steps(author, given.map(row => `## 核验${row.n}\n${row.said}\n依据 ${row.path}#L1-L4\n`).join('\n'), { ...head, name: 'warden_confirmed' });
    assert.deepEqual(author.run(['review', author.task, '--summary']).unwritten?.conditions, review.unwritten.conditions);
    return prepared.unwritten.conditions;
  };
  const bare = list => list.map(({ said: _, ...row }) => row);
  const all = listed(rows);
  assert.ok(all.length < rows.length);
  const same = listed(rows.filter(row => all.some(place => place.at.startsWith(row.path))));
  assert.deepEqual(bare(all), bare(same));
  assert.deepEqual(all, same);
  assert.ok(all.some(row => row.said));
  assert.ok(Buffer.byteLength(JSON.stringify(all)) <= 3600);
});
