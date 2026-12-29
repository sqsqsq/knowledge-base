import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import test from 'node:test';
import { library, open } from './fixtures/v311/author.mjs';

const proof = (id, location) => ({ id, type: 'Evidence', name: id, source: 'handbook', version: 'a'.repeat(40), location });
const records = () => [
  proof('E1', 'stores.md#L3-L9'), proof('E2', 'stores.md#L12-L14'), proof('E3', 'desk.md#L1-L4'),
  { id: 'M1', type: 'BusinessObject', name: '借用物资', evidence: ['E1'],
    scenarios: [{ id: 'S1', name: '临时领用', uses: 'M1', evidence: ['E1'] }, { id: 'S2', name: '长期配发', uses: 'M1', evidence: ['E2'] }],
    fields: [{ id: 'cap', name: '单次上限', value: 20, unit: '件', kind: 'requirement', scope: '仓库甲', evidence: ['E1'] }] },
  { id: 'R1', type: 'BusinessRule', name: '领用审批', controls: 'M1', event: '领用', applies_to: ['S1'], evidence: ['E1'],
    unknown: ['夜间由谁代批还没有材料说明', { id: 'U1', text: '跨仓是否合并计数待确认', affects: ['big'], evidence: ['E3'] }],
    claims: [
      { id: 'big', label: '超过五件要先审批', text: '临时领用超过 5 件时，先由值班主管批准，再出库。', kind: 'requirement', state: ['待领'], applies_to: ['S1'],
        when: { 件数: { op: 'gt', value: 5, unit: '件' }, not: { 类别: ['急救', '消防'] } }, effect: { state: '待审批', sends: ['审批单'] }, evidence: ['E1'] },
      { id: 'urgent', label: '急救物资可以先领后补', text: '急救物资先出库，24 小时内补审批。', kind: 'implementation', state: ['待领'],
        when: { 类别: '急救' }, effect: { state: '已出库', returns: '补单编号' }, depends_on: ['R1/big'], evidence: ['E2'] },
    ] },
  { id: 'R2', type: 'BusinessRule', name: '归还验收', controls: 'M1', event: '归还', evidence: ['E3'],
    claims: [{ id: 'late', label: '逾期归还要登记原因', text: '逾期归还必须登记原因，未登记不能结单。', kind: 'observation', evidence: ['E3'] }] },
];
const layout = () => ({ format: 'kb.layout/1', root: '阅读', template: 'basic/1', views: ['flow', 'role'],
  nodes: [
    { id: 'flow', title: '业务', children: ['stores'] },
    { id: 'stores', title: '物资管理', children: [], guides: ['导读/办理须知.md'] },
    { id: 'role', title: '岗位', children: ['approver'] },
    { id: 'approver', title: '审批人', children: [] },
  ],
  entries: [
    { id: 'issue', title: '临时领用', home: 'stores', links: ['approver'], members: [{ record: 'R1' }] },
    { id: 'thing', title: '物资档案', home: 'stores', members: [{ record: 'M1' }] },
  ] });
const guide = { '导读/办理须知.md': '# 办理须知\n\n先核对编号。\n', 'README.md': '# 我们的知识仓\n\n手写首页。\n' };
const files = root => readdirSync(root, { recursive: true, withFileTypes: true }).filter(row => row.isFile())
  .map(row => posix.join(row.parentPath.slice(root.length).replaceAll('\\', '/').replace(/^\//, ''), row.name)).sort();
const managed = k => Object.fromEntries(files(join(k.knowledge, '阅读')).map(path => [path, readFileSync(join(k.knowledge, '阅读', path), 'utf8')]));
function reach(root, start) {
  const seen = new Set([start]);
  for (const path of seen) if (path.endsWith('.md')) for (const [, to] of readFileSync(join(root, path), 'utf8').matchAll(/\]\(([^()\s]+)\)/g)) {
    const goal = posix.normalize(posix.join(posix.dirname(path), to));
    assert.ok(statSync(join(root, goal), { throwIfNoEntry: false })?.isFile(), path + ' -> ' + to);
    seen.add(goal);
  }
  return seen;
}

test('a K alone becomes a reading tree that opens offline from two entrances', async () => {
  const k = await library(records(), guide);
  const first = k.organize('preview').body;
  assert.equal(first.layout.source, 'suggested');
  assert.equal(k.organize('prepare', { previewDigest: first.previewDigest }).body.result, 'invalid_arguments', 'an offer is not a decision');
  const before = k.git('rev-parse', 'HEAD');
  const { shown, ready } = k.adopt(layout());
  assert.equal(ready.result, 'prepared');
  assert.equal(ready.knowledge.result, 'not_applicable');
  assert.deepEqual(shown.unassigned.items.map(row => [row.record, row.near]), [['R2', ['thing']]]);
  assert.deepEqual([shown.home.exists, shown.home.linked], [true, false]);
  assert.equal(k.git('diff', '--name-only', before.trim(), 'HEAD', '--', 'kb', 'README.md', '导读'), '');
  // Everything a reader needs is reachable from the top without a workspace.
  const seen = reach(k.knowledge, '阅读/README.md');
  for (const path of ['阅读/业务/物资管理/临时领用.md', '导读/办理须知.md', 'kb/R2.md', 'kb/E1.md']) assert.ok(seen.has(path), path);
  assert.ok(reach(join(k.workspace, shown.preview.at), '阅读/README.md').has('阅读/业务/物资管理/临时领用.md'));
  const approver = readFileSync(join(k.knowledge, '阅读/岗位/审批人/README.md'), 'utf8');
  assert.match(approver, /\]\(\.\.\/\.\.\/业务\/物资管理\/临时领用\.md\)/);
  // The page keeps every qualification of the formal record.
  const page = readFileSync(join(k.knowledge, '阅读/业务/物资管理/临时领用.md'), 'utf8');
  for (const text of ['件数 大于 5 件', '不满足（类别 为 急救、消防 之一）', '状态变为 待审批', '发送 审批单', '审批与生效范围待核实', '跨仓是否合并计数待确认',
    '夜间由谁代批还没有材料说明', '返回 补单编号', '现有实现，不代表已批准的要求', 'handbook stores.md#L3-L9', '原状态：待领', '临时领用']) {
    assert.ok(page.includes(text), text + '\n' + page);
  }
  assert.ok(!page.startsWith('---'));
  const card = readFileSync(join(k.knowledge, '阅读/业务/物资管理/物资档案.md'), 'utf8');
  assert.match(card, /单次上限：20 件（要求；范围 仓库甲）/);
  const verified = k.organize('verify', { preparation: ready.preparation }).body;
  assert.deepEqual([verified.reading.result, verified.knowledge.result, verified.reading.links.broken], ['aligned', 'not_applicable', []]);
  // The formal reader finds the same records as before.
  const { loadPages } = await k.load('access/pages');
  assert.deepEqual(loadPages({ root: k.knowledge, commit: k.git('rev-parse', 'HEAD').trim() }).map(row => row.record.id).sort(), ['E1', 'E2', 'E3', 'M1', 'R1', 'R2']);
});

test('content and places change apart, and a small change equals a clean rebuild', async () => {
  const k = await library(records(), guide);
  k.adopt(layout());
  const old = managed(k);
  const next = records();
  next.find(row => row.id === 'R1').claims[0].when.件数.value = 8;
  k.save(...next);
  k.commit();
  const late = k.organize('verify').body.reading;
  assert.equal(late.result, 'differs', 'a record merged without its pages is noticed');
  assert.deepEqual(late.stale.items.map(row => row.path), ['阅读/业务/物资管理/临时领用.md']);
  const { ready } = k.adopt();
  assert.deepEqual(ready.files.items, [{ path: '阅读/业务/物资管理/临时领用.md', op: 'update' }]);
  assert.match(managed(k)['业务/物资管理/临时领用.md'], /大于 8 件/);
  // Renaming a place moves pages and links, and leaves formal records alone.
  const renamed = layout();
  renamed.nodes[1].title = '物资服务';
  const kb = k.git('rev-parse', 'HEAD:kb');
  const { shown } = k.adopt(renamed);
  assert.equal(k.git('rev-parse', 'HEAD:kb'), kb);
  assert.equal(shown.files.items.find(row => row.path === '阅读/业务/物资服务/临时领用.md').from, '阅读/业务/物资管理/临时领用.md');
  const now = managed(k);
  assert.ok(!Object.keys(now).some(path => path.includes('物资管理')) && Object.keys(old).length === Object.keys(now).length);
  assert.equal(k.organize('verify').body.reading.result, 'aligned');
  assert.equal(k.adopt().ready.result, 'unchanged');
  const clean = await library(next, guide);
  clean.adopt(renamed);
  assert.deepEqual(managed(clean), now);
});

test('a page someone edited, a name already taken and a later merge are kept and reported', async () => {
  const k = await library(records(), guide);
  k.put('阅读/岗位/README.md', '# 我写的岗位说明\n');
  k.commit();
  const { ready } = k.adopt(layout());
  assert.deepEqual(ready.conflicts.map(row => [row.path, row.why]), [['阅读/岗位/README.md', 'occupied']]);
  k.put('阅读/业务/物资管理/物资档案.md', readFileSync(join(k.knowledge, '阅读/业务/物资管理/物资档案.md'), 'utf8') + '\n我补充的一句\n');
  k.commit();
  const next = records();
  next.find(row => row.id === 'M1').fields[0].value = 30;
  k.save(...next);
  k.commit();
  const { shown } = k.adopt();
  assert.ok(shown.conflicts.some(row => row.path === '阅读/业务/物资管理/物资档案.md' && row.why === 'edited'));
  assert.match(readFileSync(join(k.knowledge, '阅读/业务/物资管理/物资档案.md'), 'utf8'), /我补充的一句/);
  assert.equal(k.organize('verify').body.reading.result, 'differs');
  // A preview does not outlive the revision it was made for.
  const again = layout();
  again.nodes[3].title = '主管';
  const seen = k.organize('preview', { layout: again }).body;
  const base = k.git('rev-parse', 'HEAD').trim();
  k.put('导读/新.md', '# 新\n');
  k.commit();
  assert.equal(k.organize('prepare', { layout: again, previewDigest: seen.previewDigest, base }).body.result, 'stale_input');
  assert.equal(k.organize('prepare', { layout: again, previewDigest: seen.previewDigest }).body.result, 'stale_input', 'the preview is tied to its base');
});

test('a declaration that contradicts itself names the place and changes nothing', async () => {
  const k = await library(records(), guide);
  const problems = change => { const value = layout(); change(value); return k.organize('preview', { layout: value }).body; };
  const kinds = body => body.problems.map(row => row.kind);
  assert.deepEqual(kinds(problems(value => { value.entries[1].members.push({ record: 'R1', clause: 'big' }); })), ['duplicate']);
  assert.deepEqual(kinds(problems(value => { value.entries[0].exclude = [{ record: 'R1' }]; })), ['contradiction']);
  assert.deepEqual(kinds(problems(value => { value.entries[0].members.push({ record: 'R9' }); })), ['missing']);
  assert.deepEqual(kinds(problems(value => { value.entries[1].title = '临时 领用'; value.entries[0].title = '临时-领用'; })), ['path']);
  assert.deepEqual(kinds(problems(value => { value.nodes.push({ id: 'a', title: '甲', children: ['b'] }, { id: 'b', title: '乙', children: ['a'] }); })), ['cycle', 'cycle']);
  assert.deepEqual(kinds(problems(value => { value.nodes[1].guides = ['导读/没有.md']; })), ['guide']);
  for (const change of [value => { value.root = '../外面'; }, value => { value.extra = true; }, value => { value.entries[0].home = 3; }, value => { value.root = 'kb/阅读'; }]) {
    assert.equal(problems(change).result, 'invalid_arguments');
  }
  const bad = layout();
  bad.entries[0].members.push({ record: 'R9' });
  const shown = k.organize('preview', { layout: bad }).body;
  assert.equal(k.organize('prepare', { layout: bad, previewDigest: shown.previewDigest }).body.result, 'invalid_arguments');
  assert.equal(k.git('status', '--porcelain'), '');
  // Selection fills in what nobody placed, and stops where two pages both want it.
  const picked = layout();
  picked.entries[1] = { ...picked.entries[1], select: [{ rel: 'controls', to: 'M1' }] };
  assert.deepEqual(k.organize('preview', { layout: picked }).body.unassigned.items, []);
  picked.entries.push({ id: 'all', title: '全部规则', home: 'approver', select: [{ type: 'BusinessRule' }] });
  assert.deepEqual(k.organize('preview', { layout: picked }).body.unassigned.items.map(row => [row.record, row.undecided]), [['R2', ['thing', 'all']]]);
  picked.entries[2].exclude = [{ record: 'R2' }];
  assert.deepEqual(k.organize('preview', { layout: picked }).body.unassigned.items, []);
});

test('an audience copy says nothing about what was withheld', async () => {
  const rows = records();
  rows.push(proof('E9', 'secret.md#L1'), { id: 'R9', type: 'BusinessRule', name: '密级物资调拨', controls: 'M1', event: '调拨', evidence: ['E9'],
    claims: [{ id: 'x', label: '调拨要双人复核', text: '密级物资调拨由双人复核。', kind: 'implementation', evidence: ['E9'] }] });
  rows.find(row => row.id === 'R2').claims.push({ id: 'cross', label: '调拨归还走专线', text: '调拨件从专线归还。', kind: 'implementation', depends_on: ['R9/x'], evidence: ['E3'] });
  const k = await library(rows, guide);
  const value = layout();
  value.nodes.push({ id: 'secret', title: '密级调拨', children: [] });
  value.views.push('secret');
  value.entries.push({ id: 'move', title: '调拨复核', home: 'secret', members: [{ record: 'R9' }] }, { id: 'back', title: '归还', home: 'stores', members: [{ record: 'R2' }] });
  k.adopt(value);
  const body = k.organize('preview', { records: ['E1', 'E2', 'E3', 'M1', 'R1', 'R2'] }).body;
  assert.equal(body.delivery, 'copy');
  const root = join(k.workspace, body.preview.at);
  const all = files(root);
  assert.ok(all.includes('阅读/业务/物资管理/归还.md') && all.every(path => path.startsWith('阅读/')), all.join('\n'));
  reach(root, '阅读/README.md');
  const text = all.map(path => path + '\n' + readFileSync(join(root, path), 'utf8')).join('\n');
  for (const word of ['密级', '调拨', '双人', 'R9', 'E9', 'secret', '专线']) assert.ok(!text.includes(word), word + '\n' + text);
  assert.match(text, /逾期归还必须登记原因/);
  assert.match(text, /可能另有未列出的条件或例外/);
});

test('one task prepares its records together with the pages they change', async () => {
  const k = await library(records(), guide);
  k.adopt(layout());
  const author = open({ 'desk.md': '# 借用物资\n\n借用物资损坏时，领用人填写报修单，仓库甲当天换发。\n' }, '弄清损坏怎样处理', { shared: k.knowledge });
  assert.equal(author.write({ source: undefined, type: 'BusinessObject', name: '借用物资损坏', kind: 'implementation' },
    '## 损坏当天换发\n借用物资损坏时，领用人填写报修单，仓库甲当天换发。\n依据 desk.md#L3').code, 0);
  const ready = author.run(['prepare', author.task]);
  assert.equal(ready.result, 'prepared');
  assert.ok(ready.reading.files.items.some(row => row.path === '阅读/待归类.md'), JSON.stringify(ready.reading));
  author.adopt();
  const page = readFileSync(join(k.knowledge, '阅读/待归类.md'), 'utf8');
  assert.match(page, /借用物资损坏/);
  const status = author.run(['status', author.task]);
  assert.deepEqual([status.adoption.result, status.adoption.reading.result], ['visible', 'aligned']);
  assert.equal(k.organize('verify').body.reading.result, 'aligned');
});

test('a task can bring its first layout along, and a managed host decides who may arrange K', async () => {
  const k = await library(records(), guide);
  const author = open({ 'desk.md': '# 借用物资\n\n借用物资损坏时，领用人填写报修单，仓库甲当天换发。\n' }, '弄清损坏怎样处理', { shared: k.knowledge });
  author.write({ type: 'BusinessObject', name: '借用物资损坏', kind: 'implementation' },
    '## 损坏当天换发\n借用物资损坏时，领用人填写报修单，仓库甲当天换发。\n依据 desk.md#L3');
  const request = { format: 'kb.organize/1', target: 'shared', base: k.git('rev-parse', 'HEAD').trim(), layout: layout() };
  const prepare = body => author.call(['prepare', author.task, '--request-file', '-'], { ...request, ...body }).body;
  const shown = prepare({ action: 'preview' });
  assert.equal(shown.reading.unassigned.total, 2, JSON.stringify(shown));
  assert.equal(prepare({ action: 'prepare', previewDigest: 'f'.repeat(64) }).result, 'stale_input');
  const ready = prepare({ action: 'prepare', previewDigest: shown.reading.previewDigest });
  assert.equal(ready.result, 'prepared', JSON.stringify(ready).slice(0, 800));
  k.git('apply', '--index', join(author.workspace, ready.patch));
  k.commit();
  assert.ok(existsSync(join(k.knowledge, 'kb-layout/layout.json')));
  assert.equal(k.organize('verify').body.reading.result, 'aligned');

  const { assembleManagedWorkspace } = await k.load('api/managed-workspace');
  const inactive = async () => ({ status: 'raw', reason: 'inactive' });
  const managed = organize => assembleManagedWorkspace(k.workspace, { version: 'layout-test' }, { select: inactive, recheck: inactive },
    { conventionWorkspaceV: 1, grant: () => undefined, ...(organize && { organize }) });
  const base = k.git('rev-parse', 'HEAD').trim();
  const ask = (api, action, rest) => api.run(['organize', '--request-file', '-'], JSON.stringify({ format: 'kb.organize/1', action, target: 'shared', base, ...rest }));
  await assert.rejects(ask(managed(), 'preview'), /未获准/);
  const whole = managed(() => ({ actor: 'librarian', scope: 'all' }));
  assert.equal((await ask(whole, 'preview')).result, 'ok');
  const part = managed(() => ({ actor: 'librarian', scope: 'desk', records: ['M1', 'E1', 'E2'] }));
  const copy = await ask(part, 'preview', { records: ['M1', 'R1', 'E1', 'E2'] });
  assert.deepEqual([copy.delivery, copy.summary.records], ['copy', 1], 'a request cannot widen the grant');
  await assert.rejects(ask(part, 'prepare', { previewDigest: copy.previewDigest }), /不能准备整仓/);
  await assert.rejects(ask(part, 'verify'), /不能核对整仓/);
  assert.equal(copy.withheld, undefined, 'a limited caller is not told how much is missing');
  await assert.rejects(ask(managed(() => ({ actor: 'librarian', scope: 'desk', records: null })), 'preview'), /未获准/);
});

test('every value of a rule reaches its page, whatever the field', async () => {
  const k = await library([], guide);
  const { compileLayout } = await k.load('knowledge/projection/layout');
  const rule = { id: 'R', type: 'BusinessRule', name: 'n-rule', controls: 'O', event: 'n-event', stage: 'n-stage', time_basis: 'n-basis', zone: 'n-zone',
    applies_to: ['U'], within: { region: 'n-region' }, scope: 'n-scope', evidence: ['E'], stateless: 'n-stateless', aliases: ['n-alias'],
    premises: [{ id: 'P', text: 'n-premise', evidence: ['E'] }], conditions: { axis: { named: ['a'], unseen: ['n-unseen'], rest: 'n-rest' } },
    unknown: ['n-open', { id: 'L', text: 'n-limit', affects: ['R/C'], evidence: ['E'] }],
    claims: [{ id: 'C', label: 'n-label', text: 'n-text', kind: 'observation', state: ['n-state'], modality: 'must_not', order: 'n-order', from: '2027-01-01', until: '2028-02-03',
      status: 'conflict', premises: ['P'], depends_on: ['O.n-field'], evidence: ['E'],
      when: { any: [{ axis: 'n-equal' }, { amount: { op: 'lte', value: 77, unit: 'n-unit' } }], not: { all: [{ other: ['n-one', 'n-two'] }, { use: 'U' }] } },
      effect: { state: { set: 'n-set' }, returns: 'n-return', sends: ['n-send'], total: { value: 88, unit: 'n-coin' }, before: ['R/C', 'R/D'] } },
    { id: 'D', label: 'n-second', text: 'n-other', kind: 'implementation', evidence: ['E'] }] };
  const thing = { id: 'O', type: 'BusinessObject', name: 'n-object', evidence: ['E'], states: [{ id: 'T', name: 'n-standing' }],
    fields: [{ id: 'F', name: 'n-field', value: 99, unit: 'n-measure', kind: 'k', status: 'n-status', scope: 'n-where', qualifier: 'n-only', text: 'n-words', evidence: ['E'] }],
    links: [{ id: 'K', rel: 'reads', to: 'U', role: 'n-role', kind: 'k', scope: 'n-range', qualifier: 'n-limit2', text: 'n-link', evidence: ['E'] }],
    key: { field: 'n-key', from: 'n-from', retry: 'n-retry' }, unknown: ['n-doubt'] };
  const decision = { id: 'D1', type: 'Decision', name: 'n-decision', status: 'approved', authority: 'n-board', from: '2027-05-06', until: 'open', scope: 'n-agreed',
    over: 'R/C', under: ['R/D'], when: { axis: 'n-when' }, slots: ['n-slot'], evidence: ['E'] };
  const user = { id: 'U', type: 'Scenario', name: 'n-use', evidence: ['E'] };
  const proof = { id: 'E', type: 'Evidence', name: 'n-proof', source: 'n-source', location: 'n-place#L1-L2', version: 'n-version', evidence: [] };
  const rows = [rule, thing, decision, user, proof];
  const page = { format: 'kb.layout/1', root: 'read', template: 'basic/1', views: ['v'], nodes: [{ id: 'v', title: 'v', children: [] }],
    entries: [{ id: 'e', title: 'e', home: 'v', members: ['R', 'O', 'D1', 'U'].map(record => ({ record })) }] };
  const made = compileLayout({ records: rows, layout: page, paths: new Map(rows.map(row => [row.id, 'kb/' + row.id + '.md'])), guides: new Map() });
  assert.deepEqual([made.problems, made.unassigned], [[], []]);
  const text = made.files.get('read/v/e.md');
  const words = JSON.stringify(rows).match(/n-[a-z0-9]+|\b(?:77|88|99|20\d\d-\d\d-\d\d)\b/g);
  // An evidence record is shown by its place in the original, so its own title is the only word left out.
  assert.deepEqual([...new Set(words)].filter(word => !text.includes(word)), ['n-proof']);
  assert.match(text, /不得/);
  assert.match(text, /冲突/);
});

test('records saved from prose read as the author wrote them, without identities or digests', async () => {
  const author = open({ 'desk.md': '# 借用物资\n\n借用物资损坏时，仓库甲当天换发。\n\n换发后旧件须封存。\n' }, '弄清损坏怎样处理');
  author.write({ type: 'BusinessObject', name: '借用物资', kind: 'document' },
    '## 损坏当天换发\n借用物资损坏时，仓库甲当天换发。\n依据 desk.md#L1-L3\n\n## 旧件封存\n换发后旧件须封存。\n依据 desk.md#L5-L5');
  author.adopt();
  const base = author.git('rev-parse', 'HEAD').trim();
  const shown = author.run(['organize', '--request-file', '-'], { format: 'kb.organize/1', action: 'preview', target: 'shared', base });
  const at = join(author.workspace, shown.preview.at);
  const pages = files(at).filter(path => path.startsWith('阅读/')).map(path => readFileSync(join(at, path), 'utf8')).join('\n');
  for (const wanted of ['## 损坏当天换发', '## 旧件封存', '仅见于文档', '受控原文 1']) assert.ok(pages.includes(wanted), wanted);
  // Identities stay in link targets. Nothing a reader sees is one.
  assert.doesNotMatch(pages.replace(/\]\([^)]*\)/g, ']'), /[0-9a-f]{12,}|document_only/);
});

test('content held back from a change stays out of every reading page', async () => {
  const k = await library([], guide);
  const { selectPreparation } = await k.load('app/production/coverage-delivery');
  const { compileLayout } = await k.load('knowledge/projection/layout');
  const official = records().map(record => ({ path: 'kb/' + record.id + '.md', record, text: '' }));
  const old = official.find(row => row.record.id === 'R2').record;
  const added = { id: 'R9', type: 'BusinessRule', name: '尚待核实的报废口径', controls: 'M1', evidence: ['E3'], claims: [{ id: 'c', text: '满三年直接报废。', kind: 'observation', evidence: ['E3'] }] };
  const revised = { ...old, name: '归还与报废', claims: [{ ...old.claims[0], text: '归还口径已改，见报废规定。', depends_on: ['R9/c'] }] };
  const { records: allowed, held } = selectPreparation(official, [{ id: 'R9', after: added }, { id: 'R2', before: old, after: revised }], ['R9']);
  assert.deepEqual([...held].sort(), ['R2', 'R9'], 'what rests on held content waits as well');
  const { files } = compileLayout({ records: allowed, layout: { ...layout(), entries: [...layout().entries,
    { id: 'back', title: '归还', home: 'stores', members: [{ record: 'R2' }] }] }, paths: new Map(), guides: new Map(Object.entries(guide)) });
  const text = [...files.values()].join('\n');
  assert.match(text, /逾期归还必须登记原因/, 'the value in force stays');
  assert.doesNotMatch(text, /报废|R9/);
});

test('what is no longer in force or still open stays visible wherever its content is named', async () => {
  const k = await library([], guide);
  const { compileLayout } = await k.load('knowledge/projection/layout');
  const long = '除急救与消防物资以外，单次领用数量超过五件并且没有取得值班主管书面批准，也没有在二十四小时以内事后补录登记的临时领用申请，一律不得办理出库。';
  const claims = [{ id: 'c', text: long, kind: 'implementation', when: { 件数: { op: 'gt', value: 5 } }, evidence: ['E'] }, { id: 'd', label: '调拨可以免审批', status: 'withdrawn', text: '调拨免审批。', kind: 'implementation', evidence: ['E'], state: ['WAIT'] }];
  const rule = { id: 'R', type: 'BusinessRule', name: '领用', status: 'withdrawn', controls: 'O', evidence: ['E'], claims,
    unknown: [{ text: '件数是否含附件尚未确认', affects: ['件数'] }, { text: '夜间谁代批没有说明', affects: ['O'] }], conditions: { 渠道: { named: ['a'], unseen: ['自助柜'] } } };
  const rows = [rule, { id: 'O', type: 'BusinessObject', name: '申请', evidence: ['E'], states: [{ id: 'WAIT', name: '等待批准' }], fields: [{ id: 'c', name: '单次上限', value: 5 }],
    claims: [{ id: 'c', label: '申请只能提交一次', text: '一单*一次*即可，见 [附表](limits.md)，且 <数量> 与 <count> 相同。\n```\n未闭合', kind: 'implementation', valid: { from: '2027-01-01' }, evidence: ['E'] },
      { id: 'e', label: '另见 [审批单](https://example.invalid)', text: '依赖。', kind: 'implementation', valid: { from: '2027-01-01', until: null }, depends_on: ['O/c'], evidence: ['E'] }] },
  { id: 'E', type: 'Evidence', name: 'e', source: 's', location: 'a.md#L1', evidence: [] }];
  const page = { format: 'kb.layout/1', root: 'read', template: 'basic/1', views: ['v'], nodes: [{ id: 'v', title: 'v', children: [] }],
    entries: [{ id: 'r', title: 'r', home: 'v', members: [{ record: 'R' }] }, { id: 'o', title: 'o', home: 'v', members: [{ record: 'O' }] }] };
  const compile = records => compileLayout({ records, layout: page, paths: new Map(rows.map(row => [row.id, 'kb/' + row.id + ' (new).md'])), guides: new Map() });
  const { files } = compile(rows);
  assert.deepEqual([...compile([...rows].reverse()).files], [...files], 'the order records arrive in changes nothing');
  const text = files.get('read/v/r.md');
  const [first, second] = text.split('\n## ').slice(1);
  assert.match(first.split('\n')[0], /…$/);
  for (const part of [first, second]) for (const wanted of ['已撤回', '夜间谁代批没有说明', '渠道 尚未见到取值 自助柜']) assert.ok(part.includes(wanted), wanted + '\n' + part);
  assert.ok(first.includes('件数是否含附件尚未确认') && !second.includes('件数是否含附件尚未确认'));
  assert.match(second, /原状态：等待批准/);
  assert.match(files.get('read/v/README.md'), /调拨可以免审批（已撤回）/);
  const other = files.get('read/v/o.md');
  assert.match(other, /一单\\\*一次\\\*即可，见 \\\[附表\]\(limits\.md\)，且 <数量> 与 \\<count>/u);
  assert.match(other, /未闭合\n```\n\n- /);
  assert.match(other, /2027-01-01 起，未设截止/);
  assert.match(other, /2027-01-01 起，截止未知/);
  assert.match(other, /依赖：申请只能提交一次/);
  assert.match(other, /## 另见 \\\[审批单\\\]/);
  assert.match(other, /kb\/O%20%28new%29\.md/);
});

test('pages stay with the tool across merges, split reviews and a new root, and a person\'s page never vanishes', async () => {
  const both = () => { const value = layout(); value.entries = [{ id: 'all', title: '领用与归还', home: 'stores', members: [{ record: 'R1' }, { record: 'R2' }, { record: 'M1' }] }]; return value; };
  const k = await library(records(), guide);
  k.adopt(both());
  const at = '阅读/业务/物资管理/领用与归还.md';
  const base = k.git('rev-parse', 'HEAD').trim();
  const edit = (id, text) => { const row = records().find(item => item.id === id); row.claims[0].text = text; k.save(row); k.commit(); };
  edit('R1', '临时领用超过 8 件时，先批准，再出库。'); k.adopt();
  k.git('branch', 'side'); k.git('reset', '-q', '--hard', base);
  edit('R2', '逾期归还必须登记原因和天数。'); k.adopt();
  k.git('-c', 'user.name=r', '-c', 'user.email=r@example.invalid', 'merge', '-q', '--no-edit', 'side');
  assert.equal(k.organize('verify').body.reading.result, 'aligned');
  edit('R1', '临时领用超过 3 件时，先批准，再出库。');
  assert.deepEqual(k.adopt().shown.conflicts, []);
  assert.match(readFileSync(join(k.knowledge, at), 'utf8'), /超过 3 件/);

  // Pages reviewed before the records they were made from.
  const row = records().find(item => item.id === 'R1');
  row.claims[0].text = '临时领用超过 4 件时，先批准，再出库。';
  k.save(row); k.commit(); k.adopt();
  const page = readFileSync(join(k.knowledge, at), 'utf8');
  k.git('reset', '-q', '--hard', 'HEAD~2'); k.put(at, page); k.commit(); k.save(row); k.commit();
  edit('R1', '临时领用超过 2 件时，先批准，再出库。');
  assert.deepEqual(k.adopt().shown.conflicts, []);

  // The declaration itself is edited by a reviewer. What was generated under the old root goes, what a person changed stays and is named.
  k.put('阅读/业务/README.md', '# 我改过\n'); k.commit();
  k.put('kb-layout/layout.json', JSON.stringify({ ...both(), root: '目录' }, null, 2) + '\n'); k.commit();
  k.adopt();
  assert.deepEqual(Object.keys(managed(k)), ['业务/README.md']);
  const after = k.organize('verify').body.reading;
  assert.deepEqual([after.result, after.conflicts.map(item => item.why)], ['differs', ['edited']]);
  const asked = k.organize('preview').body;
  assert.match(k.organize('prepare', { previewDigest: asked.previewDigest }).body.next, /冲突/);

  // A declaration that is there but cannot be read is not the same as none.
  k.put('kb-layout/layout.json', Buffer.from('\ufeff' + JSON.stringify(both()), 'utf16le')); k.commit();
  assert.equal(k.organize('verify').body.reading.result, 'differs');
  assert.deepEqual(k.organize('preview', { layout: both() }).body.conflicts.map(item => item.why).filter(why => why === 'layout'), ['layout']);
});

test('names that some systems cannot tell apart or hold are refused before anything is prepared', async () => {
  const k = await library(records(), guide);
  const value = layout();
  value.nodes[1].title = 'Stores';
  k.adopt(value);
  const next = structuredClone(value);
  next.nodes[1].title = 'stores';
  const shown = k.organize('preview', { layout: next }).body;
  assert.ok(shown.conflicts.some(row => /只差大小写/.test(row.text)));
  assert.equal(shown.summary.remove, 0, 'the old pages stay while the new name cannot be used');
  next.nodes[1].title = '业'.repeat(75); next.nodes[0].title = '管'.repeat(75); next.entries[0].title = '领'.repeat(70);
  assert.ok(k.organize('preview', { layout: next }).body.problems.some(row => row.kind === 'path' && /不能检出/.test(row.text)));
});
