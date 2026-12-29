import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const lines = ['# 单据说明', '归还申请是员工先垫付费用后要求公司归还的申请。', '业务申请是员工提出、由公司决定是否办理的请求。', '归还申请属于业务申请。', '财务部门把归还申请叫做报销单。'];
const files = { 'rules.md': lines.join('\n') + '\n', 'copy.md': lines.slice(3).join('\n') + '\n', 'ledger.md': '# 对账\n月末对账时，报销单仅指已经入账的凭证，不是申请。\n差旅申请不属于业务申请。\n',
  'page.ts': "export const tip = '报销单是财务入账用的凭证';\nexport const title = '报销单';\n", 'page.test.ts': "expect(title).toBe('报销单');\n" };
const object = (id, name, line) => `## ${id} object\ngroup: ${id}\ntype: BusinessObject\nname: ${name}\nanchor: ${name}\nbasis: rules.md#L${line}\n` +
  `## ${id}-is claim\ngroup: ${id}\ntarget: @${id}\nkind: document\nscope: 单据说明\ntext: ${lines[line - 1]}\nbasis: rules.md#L${line}\n`;
const facts = object('refund', '归还申请', 2) + object('request', '业务申请', 3) +
  [4, 5].map(line => `## f${line} claim\ngroup: refund\ntarget: @refund\nkind: document\nscope: 单据说明\ntext: ${lines[line - 1]}\nbasis: rules.md#L${line}\n`).join('');
const judged = (id, kind, line, rest) => `## ${id} domain\nkind: ${kind}\ntarget: 归还申请\n${rest}\ndomain-space: 公司A\ndomain-from: open\ndomain-until: open\nbasis: rules.md#L${line}\ntext: 原件写明。\n`;
const send = (f, id, body) => f.call(['write', f.task, '--request-file', '-'], `request: ${id}\nat: ${f.at()}\nmode: apply\n${body}`).body;

test('the originals are asked what they call things, and again whether a judgement made from them still fits', () => {
  const f = open(files, '说明单据', { domain: { review: 'kb-review', spaces: ['公司A'] } });
  assert.equal(send(f, 'g', facts).result, 'saved');
  const first = f.run(['prepare', f.task]);
  assert.deepEqual(first.unwritten?.stated?.map(row => [row.kind, row.target, row.to ?? row.name, row.text]).sort(),
    [['is_a', '归还申请', '业务申请', lines[3]], ['label', '归还申请', '报销单', lines[4]]], JSON.stringify(first.unwritten));
  assert.deepEqual([first.unwritten.doubts, /domain/u.test(first.unwritten.note)], [undefined, true]);
  const saved = send(f, 'd', judged('called', 'label', 5, 'name: 报销单') + judged('up', 'is_a', 4, 'to: 业务申请\ndomain-axis: 单据:办理'));
  assert.ok(saved.domain.every(row => row.status === 'recorded'), JSON.stringify(saved.domain));
  const next = f.run(['prepare', f.task]);
  assert.equal(next.unwritten?.stated, undefined, 'what was judged or already shown is not asked again');
  // The place that limits the name comes before the one that says what it is in its own way. A plain use, a copy and a test file say nothing new.
  assert.deepEqual(next.unwritten?.doubts?.map(row => [row.at, row.about === saved.domain[0].proposal]), [['ledger.md#L2-L2', true], ['page.ts#L1-L1', true]], JSON.stringify([next.unwritten, saved.domain]));
  // Looking at them and correcting something is an answer. The same places are not raised again.
  const { proposal, digest } = saved.domain[1];
  assert.equal(send(f, 'e', `## e domain\ntarget: ${proposal}\ndomain-action: revise\ndomain-prior: ${digest}\ntext: 差旅申请另有流程，不在其中。\n`).domain[0].status, 'recorded');
  assert.equal(f.run(['prepare', f.task]).unwritten?.doubts, undefined);
});

test('examples given for a defined name are its kinds, a denial in the next sentence notwithstanding, and other examples are not', () => {
  const said = { 'one.md': '# 一\n业务申请是员工提出、由公司决定的请求，例如归还申请、休假单。休假单不属于此处。\n', 'two.md': '# 二\n归还申请要附齐清单，例如业务申请的回执。\n' };
  const f = open({ 'rules.md': lines.slice(0, 3).join('\n') + '\n', ...said }, '说明单据', { domain: { review: 'kb-review', spaces: ['公司A'] } });
  assert.equal(send(f, 'g', object('refund', '归还申请', 2) + object('request', '业务申请', 3)).result, 'saved');
  const { unwritten } = f.run(['prepare', f.task]);
  assert.deepEqual(unwritten?.stated?.map(row => [row.kind, row.target, row.to, row.at]), [['is_a', '归还申请', '业务申请', 'one.md#L2-L2']], JSON.stringify(unwritten));
});

test('a workspace that has nobody to decide on kinds is not asked about them', () => {
  const f = open(files, '说明单据');
  send(f, 'g', facts);
  const { unwritten } = f.run(['prepare', f.task]);
  assert.deepEqual([unwritten?.stated, unwritten?.doubts], [undefined, undefined]);
});

test('an original that contradicts a judgement is reached wherever it stands, without the draft having to change', () => {
  // Every appendix repeats both names without saying anything about them.
  const filler = Object.fromEntries(Array.from({ length: 70 }, (_, at) => ['m' + String(at).padStart(3, '0') + '.md', `# 归还申请和业务申请 附录 ${at}\n`]));
  const against = '自试行期起，归还申请不属于业务申请。';
  const f = open({ 'rules.md': files['rules.md'], ...filler, 'z.md': against + '\n' }, '说明单据', { domain: { review: 'kb-review', spaces: ['公司A'] } });
  send(f, 'g', facts);
  const [{ proposal, status }] = send(f, 'd', judged('up', 'is_a', 4, 'to: 业务申请\ndomain-axis: 单据:办理')).domain;
  assert.equal(status, 'recorded');
  // As a larger set of originals leaves it: the lookup has only come this far.
  const db = new DatabaseSync(join(f.workspace, '.kb/tasks.sqlite'));
  db.exec('DELETE FROM scan_keys WHERE member>64; UPDATE scan_key_pages SET source=0, cursor=64');
  const rows = () => db.prepare('SELECT count(*) AS n FROM scan_keys').get().n;
  const before = rows();
  const look = command => { const { unwritten } = f.run([...command, f.task]); return [unwritten?.doubts?.map(row => [row.at, row.about, row.text]), /尚未建完/u.test(unwritten?.note)]; };
  // Looking extends nothing, so it does not find what has not been looked through.
  assert.equal(look(['review', '--summary'])[0], undefined);
  assert.equal(rows(), before);
  const found = [['z.md#L1-L1', proposal, against]];
  assert.deepEqual([look(['prepare']), look(['prepare'])], [[found, false], [found, false]]);
  db.close();
});
