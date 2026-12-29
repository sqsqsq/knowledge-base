import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const old = ['# 综合凭单', '综合凭单用来提出垫付归还，也用来下载入账凭证。', '每次最多提交 50 张票据。', '下载后不能修改。'];
const now = ['# 凭单拆分', '归还申请是员工先垫付费用后要求公司归还的申请。', '入账凭证是归还完成后供员工下载留存的凭证。', '每次最多提交 50 张票据。', '每次最多提交 100 张票据。',
  '综合凭单从七月起分为归还申请和入账凭证，提交用归还申请，查凭证用入账凭证。', '旧的下载限制不再使用。'];
const setting = { review: 'kb-review', spaces: ['公司A'] };
const object = (id, name, line) => `## ${id} object\ngroup: ${id}\ntype: BusinessObject\nname: ${name}\nanchor: ${name}\nbasis: rules.md#L${line}\n`;
const claim = (id, target, text, line, group = target) => `## ${id} claim\ngroup: ${group}\ntarget: ${target.startsWith('@') ? target : '@' + target}\nkind: document\nscope: 凭单办理\ntext: ${text}\nbasis: rules.md#L${line}\n`;
const move = (id, change, sources, to, more = '') => `## ${id} domain\nkind: evolution\ndomain-change: ${change}\n${sources.map(row => 'domain-source: ' + row + '\n').join('')}${to.map(row => 'domain-to: ' + row + '\n').join('')}` +
  `domain-space: 公司A\ndomain-from: 2026-07-01T00:00:00+08:00\ndomain-until: open\nbasis: rules.md#L6\ntext: 按用途分开维护，只有旧名时无法判断。\n${more}`;
const writer = f => (id, body, mode = 'apply') => f.call(['write', f.task, '--request-file', '-'], `request: ${id}\nat: ${f.at()}\nmode: ${mode}\n${body}`).body;

test('an old reference gets its successors only when what it was and where it goes can both be checked', () => {
  const before = open({ 'rules.md': old.join('\n') + '\n' }, '说明凭单的办理', { domain: setting });
  assert.equal(writer(before)('g', object('slip', '综合凭单', 2) + claim('is', 'slip', old[1], 2) + claim('limit', 'slip', old[2], 3) + claim('fixed', 'slip', old[3], 4)).result, 'saved');
  before.adopt();
  const commit = before.git('rev-parse', 'HEAD').trim();
  const f = open({ 'rules.md': now.join('\n') + '\n' }, '说明凭单拆分后的办理', { domain: setting, shared: before.knowledge });
  const send = writer(f);
  const refs = Object.fromEntries(f.run(['review', f.task, '--section', '/writeReferences']).review.records.map(row => row.value).map(row => [row.name, row.ref]));
  assert.ok(refs[old[2]], JSON.stringify(refs));
  const facts = object('ask', '归还申请', 2) + claim('ask-is', 'ask', now[1], 2) + claim('ask-limit', 'ask', now[3], 4) + claim('ask-more', 'ask', now[4], 5) +
    object('proof', '入账凭证', 3) + claim('proof-is', 'proof', now[2], 3) + claim('told', '@ask', now[5], 6, 'ask');
  const answer = send('g', facts + [
    move('parts', 'split', ['综合凭单'], ['@ask when 目的 = 提交', '@proof when 目的 = 查凭证']),
    move('more', 'move', [refs[old[2]]], ['@ask-more']),
    move('limit', 'move', [refs[old[2]]], ['@ask-limit']),
    move('gone', 'retire', [refs[old[3]]], []),
    move('part', 'move', [refs[old[1]]], ['@ask']), move('never', 'retire', ['@ask-is'], []), move('lost', 'retire', ['0'.repeat(40) + '/C9'], []),
    move('one', 'split', ['综合凭单'], ['@ask']), move('odd', 'split', ['综合凭单'], ['@ask when 目的', '@proof']),
  ].join(''));
  assert.deepEqual(answer.domain.map(row => [row.id, row.status]), [['parts', 'recorded'], ['more', 'stale_input'], ['limit', 'recorded'], ['gone', 'recorded'], ['part', 'stale_input'],
    ['never', 'needs_evidence'], ['lost', 'needs_evidence'], ['one', 'needs_evidence'], ['odd', 'unsupported']], JSON.stringify(answer.domain, null, 1));
  assert.match(answer.domain[1].reason, /数量/u);
  // The same old wording cannot be sent to two places at once.
  assert.equal(send('two', move('again', 'replace', [refs[old[2]]], [now[4]])).domain[0].status, 'conflict');
  const { statements } = { statements: f.run(['review', f.task, '--section', '/domain/statements']).review.records.map(row => row.value) };
  const split = statements.find(row => row.statement.change === 'split').statement;
  assert.deepEqual(split.sources.map(row => row.ref.split('/')[0]), [commit]);
  assert.deepEqual(split.destinations.map(row => row.when), [{ 目的: '提交' }, { 目的: '查凭证' }]);
  f.adopt();
  assert.equal(f.run(['status', f.task]).adoption.domain.every(row => row.status === 'visible'), true);
});

test('old wording is not taken away while its successor cannot stand', () => {
  const before = open({ 'rules.md': old.join('\n') + '\n' }, '说明凭单的办理', { domain: setting });
  writer(before)('g', object('slip', '综合凭单', 2) + claim('is', 'slip', old[1], 2) + claim('limit', 'slip', old[2], 3));
  before.adopt();
  const f = open({ 'rules.md': now.join('\n') + '\n' }, '说明凭单拆分后的办理', { shared: before.knowledge });
  const send = writer(f);
  const limit = f.run(['review', f.task, '--section', '/writeReferences']).review.records.map(row => row.value).find(row => row.name === old[2]).ref;
  const answer = send('g', object('ask', '归还申请', 2) + claim('ask-is', 'ask', now[1], 2) + claim('ask-limit', 'ask', now[3], 4) + claim('told', '@ask', now[5], 6, 'ask') +
    `## drop withdraw\ngroup: ask\ntarget: ${limit}\nreason: 已移到归还申请\nbasis: rules.md#L6\n` + move('limit', 'move', [limit], ['@ask-limit']));
  assert.equal(answer.domain[0].status, 'recorded', JSON.stringify([answer.domain, answer.items]));
  const refused = f.call(['prepare', f.task]).body;
  assert.match(JSON.stringify(refused), /去向还不能成立.*审批/u);
  const { id, digest } = f.run(['review', f.task, '--section', '/domain/statements']).review.records[0].value;
  assert.equal(send('undo', `## undo domain\ntarget: ${id}\ndomain-action: withdraw\ndomain-prior: ${digest}\ntext: 当前没有审批人，只交付撤下。\n`).domain[0].status, 'recorded');
  assert.equal(f.run(['prepare', f.task]).result, 'prepared');
});
