import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { open } from './fixtures/v311/author.mjs';

const says = {
  ask: '归还申请是员工先垫付后要求归还的申请。', asked: '归还申请是员工先垫付费用、经批准后要求公司归还的申请。', keep: '归还申请由财务保存三年。', limit: '归还申请每次最多提交 50 张票据。', wider: '归还申请每次最多提交 80 张票据。',
  form: '业务申请是员工提出、由公司决定是否办理的请求。', filed: '业务申请是财务归档三年的凭证。', under: '归还申请属于业务申请。', called: '财务部门把归还申请叫做报销单。',
  slip: '综合凭单用来提出垫付归还。', old: '综合凭单每次最多提交 50 张票据。', moved: '综合凭单的内容移到归还申请。',
};
const text = Object.values(says).join('\n') + '\n', at = key => Object.keys(says).indexOf(key) + 1;
const object = (id, name, key) => `## ${id} object\ngroup: ${id}\ntype: BusinessObject\nname: ${name}\nanchor: ${name}\nbasis: rules.md#L${at(key)}\n`;
const claim = (id, target, key, more = '', group = target.replace('@', ''), basis = `rules.md#L${at(key)}`) =>
  `## ${id} claim\ngroup: ${group}\ntarget: ${target}\nkind: document\nscope: 单据说明\ntext: ${says[key]}\nbasis: ${basis}\n${more}`;
const about = (id, name, first, ...rest) => object(id, name, first) + [first, ...rest].map(key => claim(id + '-' + key, '@' + id, key)).join('');
const judge = (id, kind, key, rest) => `## ${id} domain\nkind: ${kind}\n${rest}\ndomain-from: open\ndomain-until: open\nbasis: rules.md#L${at(key)}\ntext: 原件写明。\n`;
const change = (id, row, action, rest = '') => `## ${id} domain\ntarget: ${row.id}\ndomain-action: ${action}\ndomain-prior: ${row.digest}\ntext: 重新核对。\n${rest}`;
const isA = (from, to) => judge('kind', 'is_a', 'under', `target: ${from}\nto: ${to}\ndomain-axis: 办理`);
const facet = (from, to) => judge('group', 'facet', 'under', `target: ${from}\nto: ${to}\ndomain-axis: 流程`);
const label = (id, target, name, key) => judge(id, 'label', key, `target: ${target}\nname: ${name}`);
const move = (id, how, from, ...to) => judge(id, 'evolution', 'moved', `domain-change: ${how}\ndomain-source: ${from}\n` + to.map(way => 'domain-to: ' + way).join('\n'));

let count = 0;
function start(shared, files = {}) {
  const f = open({ 'rules.md': text, ...files }, '说明单据', { domain: { review: 'kb-review', spaces: ['公司A'] }, shared });
  const revision = () => f.run(['review', f.task, '--summary']).writeRevision;
  const send = body => f.call(['write', f.task, '--request-file', '-'], `request: r${++count}\nat: ${revision()}\nmode: apply\n${body}`).body;
  const section = path => (f.call(['review', f.task, '--section', path, '--page-size', '100']).body.review?.records ?? []).map(row => row.value);
  const save = body => { const told = send(body); assert.ok(['saved', 'recorded'].includes(told.result), JSON.stringify(told)); return told; };
  return Object.assign(f, { revision, send, save, rows: () => section('/domain/statements'), ref: name => section('/writeReferences').find(row => row.name === name).ref, section,
    prepare: () => f.call(['prepare', f.task]).body, commit: () => { f.git('add', '-A'); f.git('-c', 'user.name=r', '-c', 'user.email=r@example.invalid', 'commit', '-qm', 'by hand'); },
    readers() {
      const output = join(f.root, `index-${++count}.sqlite`);
      const built = spawnSync(process.execPath, [join(f.workspace, 'kit/cli/kb-index.mjs')], { cwd: f.root, encoding: 'utf8', input: JSON.stringify({ root: f.knowledge, ref: 'refs/heads/main', target: 'shared', audience: 'staff', output }) });
      return JSON.parse(built.stdout).domain?.rows ?? 0;
    } });
}
const states = told => told.domain.map(row => row.status);
const withdraw = (f, key, group, basis) => `## w-${key} withdraw\ngroup: ${group}\ntarget: ${f.ref(says[key])}\nreason: 说法变了\nbasis: rules.md#L${at(basis)}\n`;

test('a judgement follows what its object is, not how often that was read or which sentence came first', () => {
  const f = start();
  // Only the first object is defined. The other one is pinned by who it is, so a limit that changes later has no say in its name.
  f.save(about('ask', '归还申请', 'ask', 'under', 'called', 'limit') + about('form', '业务申请', 'form') + about('slip', '综合凭单', 'old') +
    isA('@ask', '@form') + facet('@ask', '@form') + label('named', '@ask', '报销单', 'called') + label('short', '@slip', '凭单', 'old'));
  f.adopt();
  const g = start(f.knowledge, { 'two.md': '# 二\n' + says.ask + '\n' });
  g.save(claim('again', '归还申请', 'ask', '', 'again', 'two.md#L2') + `## e replace\ngroup: e\ntarget: ${g.ref(says.old)}\ntext: ${says.old.replace('50', '80')}\nreason: 上限改了\nbasis: rules.md#L${at('wider')}\n`);
  assert.deepEqual(g.prepare().domainRecheck, []);
  g.adopt();
  assert.equal(g.readers(), 4);
  // A new definition stops what rested on the old one until someone looks again. Then the same judgements can be kept.
  const h = start(f.knowledge);
  h.save(withdraw(h, 'ask', 's', 'asked') + claim('new', '归还申请', 'asked', '', 's') + withdraw(h, 'form', 't', 'filed') + claim('other', '业务申请', 'filed', '', 't'));
  h.adopt();
  assert.deepEqual(h.rows().map(row => [row.kind, row.state]).sort(), [['facet', 'recheck'], ['is_a', 'recheck'], ['label', 'current'], ['label', 'recheck']]);
  const k = start(f.knowledge), waiting = k.rows().filter(row => row.state === 'recheck');
  assert.deepEqual(states(k.send(waiting.map((row, index) => change('c' + index, row, 'revise', row.kind === 'is_a' ? `to: ${k.ref(says.asked)}\n` : '')).join(''))), ['recorded', 'recorded', 'recorded']);
  k.adopt();
  assert.equal(k.readers(), 4);
});

test('a kind needs a sentence that says what the object is', () => {
  const several = about('ask', '归还申请', 'limit', 'keep', 'under', 'called') + about('form', '业务申请', 'form'), f = start();
  assert.equal(f.send(several + label('named', '@ask', '报销单', 'called')).domain[0].status, 'recorded');
  assert.equal(f.send(isA('归还申请', '业务申请')).domain[0].status, 'ambiguous', 'a name that was registered before settles no definition');
  const [row] = start().send(about('ask', '归还申请', 'limit') + about('form', '业务申请', 'form', 'under') + isA('@ask', '@form')).domain;
  assert.match(row.assumed[0], /50 张.*不像/u);
  // A better sentence written later is pointed at. It replaces the first one when the author says so.
  const g = start();
  g.save(about('ask', '归还申请', 'limit') + about('form', '业务申请', 'form', 'under') + isA('@ask', '@form'));
  g.save(claim('new', g.ref('归还申请'), 'ask', '', 'new'));
  const pinned = () => g.rows()[0].statement.subject.definition, first = pinned();
  const [kept] = g.send(change('x', g.rows()[0], 'revise')).domain, ref = g.ref(says.ask);
  assert.ok(kept.assumed[0].includes(says.ask) && kept.assumed[0].endsWith('to: ' + ref), JSON.stringify(kept));
  assert.equal(pinned(), first);
  g.save(change('x', g.rows()[0], 'revise', `to: ${ref}\n`));
  assert.notEqual(pinned(), first);
});

test('groups of one request share an original, and a judgement says so when it needs what a later group writes', () => {
  const f = start(), a = about('ask', '归还申请', 'under') + label('l', '@ask', '报销单', 'under').replace('domain\n', 'domain\ngroup: ask\n');
  const told = f.send(a + object('form', '业务申请', 'under') + claim('form-c', '@form', 'under'));
  assert.deepEqual([told.items.map(row => row.status), states(told)], [Array(4).fill('saved'), ['recorded']], JSON.stringify(told));
  // The first group cites more than its judgement does. That is its own original, not the later group's.
  const w = start(), wide = object('ask', '归还申请', 'ask') + claim('ask-c', '@ask', 'under', '', 'ask', `rules.md#L1-L${at('under')}`) + label('l', '@ask', '报销单', 'under').replace('domain\n', 'domain\ngroup: ask\n');
  assert.deepEqual(states(w.send(wide + about('form', '业务申请', 'under'))), ['recorded']);
  // Which sentence defines an object is a dependency too, and what a preview shows is what applying does.
  const p = start(), body = object('ask', '归还申请', 'ask') + object('form', '业务申请', 'form') + claim('form-c', '@form', 'form') +
    claim('def', '@ask', 'ask', '', 'd') + label('bad', '不存在', '报账单', 'called').replace('domain\n', 'domain\ngroup: d\n') + isA('归还申请', '业务申请') + claim('more', '@ask', 'keep', '', 'more');
  const [seen, done] = ['preview', 'apply'].map(mode => p.call(['write', p.task, '--request-file', '-'], `request: same-${mode}\nat: ${p.revision()}\nmode: ${mode}\n${body}`).body);
  assert.deepEqual([states(seen).map(state => state === 'recorded'), p.rows()], [[false, false], []], JSON.stringify(seen));
  assert.deepEqual(seen.items.map(row => row.status === 'preview'), done.items.map(row => row.status === 'saved'), JSON.stringify([seen.items, done.items]));
  const g = start(), early = about('ask', '归还申请', 'ask', 'under') + isA('@ask', '业务申请').replace('domain\n', 'domain\ngroup: ask\n') + about('form', '业务申请', 'form');
  for (const mode of ['preview', 'apply']) {
    const { body } = g.call(['write', g.task, '--request-file', '-'], `request: late-${mode}\nat: ${g.revision()}\nmode: ${mode}\n${early}`);
    assert.match(body.domain[0].reason, /后面的组 form/u, mode);
  }
  // Said twice, a judgement holds only once the first one is saved.
  const twice = g.send(about('ask', '归还申请', 'ask', 'called') + label('one', '归还申请', '报销单', 'called').replace('domain\n', 'domain\ngroup: g1\n') +
    label('bad', '不存在', '报账单', 'called').replace('domain\n', 'domain\ngroup: g1\n') + label('two', '归还申请', '报销单', 'called').replace('domain\n', 'domain\ngroup: g2\n'));
  assert.deepEqual([states(twice).filter(state => state === 'unchanged'), g.rows()], [[], []], JSON.stringify(twice));
});

test('a second correction keeps the first, can be taken back, and changes nothing silently', () => {
  const f = start();
  f.save(about('ask', '归还申请', 'ask', 'called', 'under') + about('form', '业务申请', 'form') + label('named', '@ask', '报销单', 'called') + isA('@ask', '@form'));
  f.adopt();
  const g = start(f.knowledge), row = g.rows().find(row => row.kind === 'label'), mine = () => g.rows().find(row => row.kind === 'label' && row.action);
  for (const rest of ['name: 报账单\n', 'domain-axis: 甲\n', 'domain-to: 业务申请\n', 'to: 业务申请\n']) assert.deepEqual(states(g.send(change('x', row, 'revise', rest))), ['unsupported'], rest);
  g.save(change('x', row, 'revise', 'domain-until: 2027-01-01T00:00:00+08:00\n'));
  g.save(change('x', row, 'revise', `basis: rules.md#L${at('under')}\n`));
  assert.equal(mine().statement.valid.until, '2027-01-01T00:00:00+08:00');
  assert.match(g.send(change('x', mine(), 'withdraw')).domain[0].reason, /照旧/u);
  assert.deepEqual(g.rows().map(row => row.state), ['current', 'current']);
  // What someone decided against is not suggested again.
  g.save(change('x', g.rows().find(row => row.kind === 'is_a'), 'withdraw'));
  g.adopt();
  const h = start(f.knowledge);
  h.save(claim('kept', '归还申请', 'keep'));
  assert.deepEqual((h.prepare().unwritten?.stated ?? []).filter(row => row.kind === 'is_a'), []);
});

test('a file changed or broken by hand is neither current nor written over', () => {
  const f = start();
  f.save(about('ask', '归还申请', 'ask', 'called') + label('named', '@ask', '报销单', 'called'));
  f.adopt();
  const file = join(f.knowledge, 'kb-domain', f.rows()[0].id + '.json'), whole = readFileSync(file, 'utf8');
  for (const [from, to] of [['"label": "报销单"', '"label": "报账单"'], [/"decision": "[^"]+"/, '"decision": "somebody"']]) {
    writeFileSync(file, whole.replace(from, to));
    f.commit();
    const [row] = start(f.knowledge).rows();
    assert.deepEqual([f.readers(), row.state], [0, 'recheck']);
  }
  const g = start(f.knowledge);
  assert.deepEqual(states(g.send(change('x', g.rows()[0], 'revise'))), ['recorded'], 'and can be sent for review again');
  g.adopt();
  assert.equal(g.readers(), 1);
  writeFileSync(file, '<<<<<<< ours\n' + whole);
  f.commit();
  const h = start(f.knowledge);
  h.save(claim('kept', '归还申请', 'keep') + label('named', '归还申请', '报销单', 'called'));
  const ready = h.prepare();
  assert.deepEqual([ready.result, ready.domain, ready.domainUnreadable.length], ['prepared', undefined, 1]);
  assert.match(ready.domainHeld[0].reasons[0], /读不出来/u);
  assert.equal(spawnSync('git', ['apply', '--check', '--index', join(h.workspace, ready.patch)], { cwd: h.knowledge }).status, 0);
});

test('where old content went is one decision that can be corrected, and holds before the old content is taken away', () => {
  const f = start();
  f.save(about('slip', '综合凭单', 'slip', 'old'));
  f.adopt();
  const first = f.git('rev-parse', 'HEAD').trim(), g = start(f.knowledge), id = g.git('grep', '-l', 'name: 综合凭单', '--', 'kb/*').trim().split('/').at(-1).slice(0, -3);
  g.save(about('ask', '归还申请', 'ask', 'limit', 'moved') + about('form', '业务申请', 'form') + move('m', 'move', g.ref(says.old), '@ask-limit'));
  g.adopt();
  const second = g.git('rev-parse', 'HEAD').trim(), h = start(f.knowledge);
  assert.equal(h.send(move('m', 'replace', '综合凭单', '归还申请 when 目的 = 提交 when 金额 <= 500 CNY')).result, 'invalid_arguments');
  // The record says the same at both revisions, so it is the same content.
  assert.deepEqual(states(h.send(move('a', 'replace', `${first}/${id}`, '归还申请') + move('b', 'replace', `${second}/${id}`, '业务申请'))), ['recorded', 'conflict']);
  const mine = () => h.rows().find(row => row.action);
  assert.deepEqual(states(h.send(move('b', 'replace', `${second}/${id}`, '业务申请'))), ['conflict']);
  assert.deepEqual(states(h.send(change('c', mine(), 'revise', 'domain-change: split\ndomain-to: 归还申请 when 份数 = 3\ndomain-to: 业务申请 when 份数 != 3\n'))), ['recorded']);
  assert.deepEqual([mine().id, mine().statement.destinations.map(way => way.when)], [mine().id, [{ 份数: 3 }, { not: { 份数: 3 } }]]);
  // Rewording the successor while the old wording goes would leave the earlier reference with nowhere to go.
  h.save(withdraw(h, 'old', 't', 'moved') + `## e replace\ngroup: t\ntarget: ${h.ref(says.limit)}\ntext: ${says.wider}\nreason: 上限改了\nbasis: rules.md#L${at('wider')}\n`);
  assert.match(JSON.stringify(h.prepare()), /去向还不能成立/u);
  h.save(change('d', h.rows().find(row => row.state === 'recheck'), 'revise', 'domain-change: replace\n'));
  assert.equal(h.prepare().result, 'prepared');
  assert.deepEqual(states(h.send(change('e', mine(), 'revise', 'domain-change: retire\n'))), ['recorded'], 'and may end with no successor');
  assert.deepEqual(mine().statement.destinations, []);
  assert.deepEqual(states(start(f.knowledge).send(move('m', 'merge', `${first}/${id}\ndomain-source: ${second}/${id}`, '归还申请'))), ['unsupported']);
});

test('an original that no longer agrees points back, and a copy drafted in two places can be taken away', () => {
  const f = start(undefined, { 'later.md': '自七月起，归还申请不再属于业务申请。\n', 'shelf.md': '# 架位\n' + says.called + '\n' });
  f.save(about('ask', '归还申请', 'ask', 'under') + about('form', '业务申请', 'form') + isA('@ask', '@form'));
  assert.equal(f.prepare().unwritten.doubts.length, 1);
  f.save(change('x', f.rows()[0], 'withdraw'));
  const other = f.section('/items').map(row => row.item).find(item => item !== f.item);
  f.save(claim('far', '归还申请', 'called', `item: ${other}\n`, 'far', 'shelf.md#L2'));
  const mine = kind => f.section('/writeReferences').filter(row => row.kind === kind && ['归还申请', says.ask, says.under, says.called].includes(row.name));
  const drop = ({ ref }) => f.send(`## w withdraw\ntarget: ${ref}\nreason: 重复\nbasis: rules.md#L1\n`).items[0].status;
  assert.equal(mine('object').length, 2);
  assert.deepEqual([...mine('claim').map(drop), ...mine('object').map(drop)], Array(5).fill('saved'));
});

test('a judgement by name is not kept when another writer stops the object it names', async () => {
  const f = start(), revision = f.revision();
  const write = body => new Promise(done => {
    const child = spawn(process.execPath, [join(f.workspace, 'kit/cli/kb.mjs'), f.workspace, 'write', f.task, '--request-file', '-', '--json'], { cwd: f.root });
    let out = '';
    child.stdout.on('data', data => { out += data; });
    child.on('close', () => done(JSON.parse(out)));
    child.stdin.end(body);
  });
  const [a, b] = await Promise.all([about('ask', '归还申请', 'ask', 'called') + label('named', '归还申请', '报销单', 'called'), about('form', '业务申请', 'form')]
    .map((body, index) => write(`request: both${index}\nat: ${revision}\nmode: apply\n${body}`)));
  assert.ok([a, b].some(row => row.result === 'saved'), JSON.stringify([a, b]));
  assert.equal(a.items?.[0]?.status === 'saved', a.domain?.[0].status === 'recorded', JSON.stringify(a));
});

test('a managed workspace takes who approves from its installation alone', async () => {
  const base = mkdtempSync(join(tmpdir(), 'kb312-managed-'));
  after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const fixture = createTrial(join(base, 'work'), packageWorkspace(base));
  writeFileSync(join(fixture.publicRoot, 'office.txt'), `# 归还申请\n\n${says.ask}\n${says.called}\n`);
  const { assembleManagedWorkspace } = await import(pathToFileURL(join(fixture.w, 'kit/api/managed-workspace.mjs')).href);
  const inactive = () => ({ status: 'raw', reason: 'inactive' }), identity = { strategy: 'anchored-local/1', namespace: 'desk', period: 'now' };
  const host = domain => assembleManagedWorkspace(fixture.w, { version: 'r1', authoring: { identity, ...(domain && { domain }) } }, { select: inactive, recheck: inactive },
    { conventionWorkspaceV: 1, grant: pin => ({ actor: 'a', scope: 'work/' + pin.item }) });
  const api = host(), started = await fixture.initManaged(api), { task } = started;
  const { item } = started.items.find(row => row.investigation?.path === 'office.txt');
  const { evidence } = await api.run(['read', task, '--item', item, '--source', 'office', '--path', 'office.txt', '--lines', '1-4']);
  const revision = (await api.run(['review', task, '--summary'])).writeRevision;
  const told = await api.write(task, { request: 'g', at: revision, mode: 'apply', intents: [
    { id: 'o', op: 'object', item, group: 'o', name: '归还申请', type: 'BusinessObject', anchor: '归还申请', basis: [evidence] },
    { id: 'c', op: 'claim', item, group: 'o', target: '@o', kind: 'document', text: says.ask, basis: [evidence] },
    { id: 'l', op: 'domain', item, kind: 'label', target: '@o', name: '报销单', basis: [evidence], text: '叫法。', domain: { space: '公司A', from: 'open', until: 'open' } }] });
  assert.equal(told.domain[0].status, 'recorded', JSON.stringify(told));
  const file = join(fixture.w, 'kb.workspace.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), domain: { review: 'self', spaces: ['公司A'] } }, null, 2) + '\n');
  assert.deepEqual((({ domain, domainHeld }) => [domain, domainHeld.length])(await api.run(['prepare', task])), [undefined, 1]);
  const prepared = await host({ review: 'board', spaces: ['公司A'] }).run(['prepare', task]);
  assert.match(readFileSync(join(fixture.w, prepared.patch), 'utf8'), /"decision": "board#/u);
});
