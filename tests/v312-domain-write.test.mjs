import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const rules = ['# 单据说明', '归还申请是员工先垫付费用后要求公司归还的申请。', '差旅申请是出差前提出的申请，尚未发生支出。', '业务申请是员工提出、由公司决定是否办理的请求。',
  '归还申请属于业务申请。', '财务部门把归还申请叫做报销单。'].join('\n') + '\n';
const lines = rules.split('\n');
const setting = { review: 'kb-review', spaces: ['公司A'] };
const object = (id, name, line) => `## ${id} object\ngroup: ${id}\ntype: BusinessObject\nname: ${name}\nanchor: ${lines[line - 1].slice(0, -1)}\nbasis: rules.md#L${line}\n`;
const said = (id, text, line) => `## ${id}-is claim\ngroup: ${id}\ntarget: @${id}\nkind: document\nscope: 单据说明\ntext: ${text}\nbasis: rules.md#L${line}\n`;
const kindOf = (id, extra = '') => `## ${id} domain\nkind: is_a\ntarget: @refund\nto: @request\ndomain-space: 公司A\ndomain-axis: 单据:办理\ndomain-from: 2026-01-01T00:00:00+08:00\ndomain-until: open\nbasis: rules.md#L5\ntext: 归还申请都由员工提出并等待公司决定，结算凭证不在其中。\n${extra}`;

function start(domain = setting, shared) {
  const f = open({ 'rules.md': rules }, '说明单据的种类', { ...(domain && { domain }), shared });
  const send = (id, body, mode = 'apply') => f.call(['write', f.task, '--request-file', '-'], `request: ${id}\nat: ${f.at()}\nmode: ${mode}\n${body}`).body;
  const domainOf = () => f.run(['review', f.task, '--section', '/domain/statements']).review.records.map(row => row.value);
  return { ...f, send, domainOf };
}
const objects = object('refund', '归还申请', 2) + said('refund', lines[1], 2) + object('request', '业务申请', 4) + said('request', lines[3], 4) +
  '## kept claim\ngroup: refund\ntarget: @refund\nkind: document\nscope: 单据说明\ntext: ' + lines[4] + '\nbasis: rules.md#L5\n';

test('an empty library gets objects and one judgement about them in a single request, and K holds it after review', () => {
  const f = start();
  // One of the two statements is worded as a definition. The receipt says that this one was taken.
  const chosen = f.send('q', objects + kindOf('d1'), 'preview');
  assert.deepEqual([chosen.domain[0].status, chosen.domain[0].assumed], ['preview', ['归还申请 的定义取：' + lines[1]]], JSON.stringify(chosen.domain));
  const preview = f.send('p', objects.replace('text: ' + lines[1], 'text: 员工先垫付、后要求公司归还的，都用它提出。') + kindOf('d1'), 'preview');
  // Neither of the two is worded as one, so the program asks which one is meant.
  assert.deepEqual(preview.domain.map(row => [row.id, row.status, row.choices?.length]), [['d1', 'ambiguous', 2]], JSON.stringify([preview.domain, preview.items]));
  assert.ok(preview.items.every(row => row.status === 'preview'), 'the objects themselves are not held back');
  const saved = f.send('g', objects + kindOf('d1').replace('target: @refund', 'target: @refund-is'));
  assert.deepEqual([saved.result, saved.domain[0].status], ['saved', 'recorded'], JSON.stringify(saved.domain));
  const { proposal: id, digest } = saved.domain[0];
  const [row] = f.domainOf();
  assert.deepEqual([row.id, row.state, row.digest, row.statement.basis.length], [id, 'eligible', digest, 1]);
  const ready = f.run(['prepare', f.task]);
  assert.deepEqual([ready.domain.map(file => file.path), ready.domainHeld], [['kb-domain/' + id + '.json'], []]);
  assert.deepEqual([ready.domain[0].says, ready.domain[0].impact], ['归还申请 是一种 业务申请（按单据:办理），范围 公司A', { gained: ['归还申请 → 业务申请'] }]);
  assert.equal(f.run(['status', f.task]).adoption.result, 'not_seen');
  f.adopt();
  assert.deepEqual([f.run(['status', f.task]).adoption.result, f.run(['status', f.task]).adoption.domain], ['visible', [{ id, status: 'visible' }]]);
  const held = JSON.parse(readFileSync(join(f.knowledge, 'kb-domain', id + '.json'), 'utf8'));
  assert.deepEqual([held.decision, held.subject.definition.split('/')[0], held.valid.until], ['kb-review#' + digest, held.subject.id, null]);
});

const label = (id, name, extra = '', target = '归还申请') => `## ${id} domain\nkind: label\ntarget: ${target}\nname: ${name}\ndomain-space: 公司A\ndomain-from: open\ndomain-until: open\nbasis: rules.md#L6\ntext: 财务部门的叫法。\n${extra}`;
const told = ['## money claim', 'group: refund', 'target: @refund', 'kind: document', 'scope: 单据说明', 'text: ' + lines[5], 'basis: rules.md#L6', ''].join('\n');
const linked = kindOf('d1').replace('target: @refund', 'target: @refund-is');

test('a judgement that cannot stand is refused with what is missing, and the rest of the request is kept', () => {
  const f = start();
  const answer = f.send('g', objects + told + linked + [
    linked.replace('d1', 'back').replace('@refund-is', '@request').replace('to: @request', 'to: @refund-is'),
    linked.replace('d1', 'day').replace('2026-01-01T00:00:00+08:00', '2026-01-01'), linked.replace('d1', 'far').replace('公司A', '公司B'),
    linked.replace('d1', 'when').replace(/domain-until.*\n/u, ''), linked.replace('d1', 'loose').replace('rules.md#L5', 'rules.md#L3'),
    label('called', '报销单', '', '@refund-is'),
  ].join(''));
  assert.deepEqual(answer.domain.map(row => [row.id, row.status]), [['d1', 'recorded'], ['back', 'conflict'], ['day', 'needs_evidence'], ['far', 'denied'],
    ['when', 'needs_evidence'], ['loose', 'needs_evidence'], ['called', 'recorded']], JSON.stringify(answer.domain));
  assert.deepEqual([answer.result, answer.items.every(row => row.status === 'saved')], ['partial', true]);
  assert.deepEqual(answer.domain[1].affected, [answer.domain[0].proposal]);
  assert.match(answer.domain[2].reason, /带时区/u);
  // The same words again change nothing, and the same request gives back its own receipt.
  const at = f.at();
  const again = f.send('g2', linked.replace('@refund-is', '归还申请').replace('@request', '业务申请'));
  assert.deepEqual([again.result, again.domain[0].status, f.at()], ['unchanged', 'unchanged', at], JSON.stringify(again.domain));
  // Two sessions that started from the same revision: the later one has to look again.
  const late = f.call(['write', f.task, '--request-file', '-'], `request: a\nat: ${at}\nmode: apply\n${label('x', '归还单')}`).body;
  const later = f.call(['write', f.task, '--request-file', '-'], `request: b\nat: ${at}\nmode: apply\n${label('x', '还款单')}`).body;
  assert.deepEqual([late.domain[0].status, later.domain[0].status], ['recorded', 'stale_input']);
});

test('without someone who decides, a judgement stays in the workspace and never reaches the prepared change', () => {
  const f = start(null);
  assert.equal(f.send('g', objects + linked).domain[0].status, 'recorded');
  const ready = f.run(['prepare', f.task]);
  assert.deepEqual([ready.domain, ready.domainHeld.length], [undefined, 1]);
  assert.match(ready.domainHeld[0].reasons[0], /审批/u);
  assert.doesNotMatch(readFileSync(join(f.workspace, ready.patch), 'utf8'), /kb-domain/u);
});

test('an adopted judgement can be added to, corrected and withdrawn on its own, and rests on the definition it was made about', () => {
  const first = start();
  const [{ proposal: id, digest }] = first.send('g', objects + told + linked).domain;
  first.adopt();
  const f = start(setting, first.knowledge);
  // Nothing about the objects changes. Only the judgements do.
  const named = f.send('n', label('called', '报销单'));
  assert.equal(named.domain[0].status, 'recorded', JSON.stringify(named.domain));
  const gone = `## w domain\ntarget: ${id}\ndomain-action: withdraw\ntext: 归还申请另由结算流程决定，不等同于业务申请。\n`;
  assert.equal(f.send('w1', gone).domain[0].status, 'stale_input');
  assert.equal(f.send('w2', gone + 'domain-prior: ' + digest + '\n').domain[0].status, 'recorded');
  const ready = f.run(['prepare', f.task]);
  assert.deepEqual([ready.changes.added.length + ready.changes.modified.length, ready.domain.map(row => row.id).sort()], [0, [id, named.domain[0].proposal].sort()]);
  f.adopt();
  assert.equal(JSON.parse(f.git('show', 'HEAD:kb-domain/' + id + '.json')).state, 'withdrawn');
  const states = () => Object.fromEntries(f.domainOf().map(row => [row.id + (row.action ? ':' + row.action : ''), row.state]));
  assert.deepEqual(states(), { [id]: 'withdrawn', [named.domain[0].proposal]: 'current', [id + ':withdraw']: 'adopted', [named.domain[0].proposal + ':add']: 'adopted' });
});

test('K alone is enough to go on judging: earlier judgements are read, corrected and prepared without any original', () => {
  const first = start();
  const [{ proposal: id, digest }] = first.send('g', objects + told + linked).domain;
  first.adopt();
  const f = start(setting, first.knowledge);
  rmSync(f.material, { recursive: true });
  const refused = f.call(['build', '--from-knowledge', '--source', 'notes', '--goal-file', '-'], '整理单据的分类');
  assert.notEqual(refused.code, 0);
  const ready = f.run(['build', '--from-knowledge', '--goal-file', '-'], '整理单据的分类');
  assert.equal(ready.result, 'waiting_for_analysis', JSON.stringify(ready));
  f.task = ready.task;
  assert.equal(f.run(['resume', f.task]).task, f.task);
  const send = (id, body) => f.call(['write', f.task, '--request-file', '-'], `request: ${id}\nat: ${f.run(['review', f.task, '--summary']).writeRevision}\nmode: apply\n${body}`).body;
  const row = f.run(['review', f.task, '--section', '/domain/statements']).review.records.map(row => row.value).find(row => row.id === id);
  assert.deepEqual([row.state, row.digest], ['current', digest]);
  const { subject, basis } = row.statement;
  // What K holds can be the basis. Something new about the business still needs an original.
  const named = send('n', `## n domain\nkind: label\ntarget: ${subject.id}\nname: 垫付单\ndomain-space: 公司A\ndomain-from: open\ndomain-until: open\nbasis: ${basis[0].member}\ntext: 原句写明先垫付后归还。\n`);
  assert.equal(named.domain?.[0]?.status, 'recorded', JSON.stringify(named));
  const claimed = send('c', `## c claim\ntarget: ${subject.id}\nkind: document\nscope: 单据\ntext: 归还申请须在三日内提交。\nbasis: ${basis[0].member}\n`);
  assert.equal(claimed.result, 'out_of_scope', JSON.stringify(claimed));
  assert.equal(send('w', `## w domain\ntarget: ${id}\ndomain-action: withdraw\ndomain-prior: ${digest}\ntext: 归还申请另由结算流程决定。\n`).domain[0].status, 'recorded');
  const prepared = f.run(['prepare', f.task]);
  assert.deepEqual([prepared.changes.added.length + prepared.changes.modified.length, prepared.domain.map(row => row.id).sort(), prepared.domainHeld], [0, [id, named.domain[0].proposal].sort(), []]);
  f.git('apply', '--index', join(f.workspace, prepared.patch));
  assert.equal(JSON.parse(readFileSync(join(f.knowledge, 'kb-domain', id + '.json'), 'utf8')).state, 'withdrawn');
});

test('people see what an object is called and what kind it is on its own page, and a copy says nothing about what it leaves out', async () => {
  const f = start();
  f.send('g', objects + told + linked + label('l', '报销单', '', '@refund-is'));
  f.run(['prepare', f.task]);
  f.adopt();
  const { knowledge: { id: target, commit: base } } = f.run(['doctor']);
  const organize = (action, more) => f.call(['organize', '--request-file', '-'], JSON.stringify({ format: 'kb.organize/1', action, target, base, ...more })).body;
  const offer = organize('preview').layout.suggestion;
  const read = seen => Object.fromEntries(seen.tree.items.filter(row => row.entry).map(row => [row.title, readFileSync(join(f.workspace, seen.preview.at, row.path), 'utf8')]));
  const whole = organize('preview', { layout: offer }), pages = read(whole);
  assert.match(pages['归还申请'], /- 又称：报销单（范围 公司A，原件未约定起止）。财务部门的叫法。 依据 \[/);
  assert.match(pages['归还申请'], /- 上位，按单据:办理：\[业务申请\]\(.+?（范围 公司A，2026-01-01T00:00:00\+08:00 起）。归还申请都由员工提出/);
  assert.match(pages['业务申请'], /- 下位，按单据:办理：\[归还申请\]/);
  const other = offer.entries.find(row => row.title === '业务申请').members.map(row => row.record);
  const all = (await f.load('access/pages')).loadPages({ root: f.knowledge, commit: base }).map(page => page.record.id);
  const alone = read(organize('preview', { layout: offer, records: all.filter(id => !other.includes(id)) }))['归还申请'];
  assert.match(alone, /又称：报销单/);
  assert.doesNotMatch(alone, /上位/);

  // The page follows a withdrawal in the same reviewed change, and what K holds can be produced again.
  const ready = organize('prepare', { layout: offer, previewDigest: whole.previewDigest });
  f.git('apply', '--index', join(f.workspace, ready.patch));
  f.git('-c', 'user.name=reviewer', '-c', 'user.email=reviewer@example.invalid', 'commit', '-qm', 'pages');
  const next = start(setting, f.knowledge);
  const called = next.domainOf().find(row => row.statement.kind === 'label');
  assert.equal(next.send('w', `## w domain\ntarget: ${called.id}\ndomain-action: withdraw\ndomain-prior: ${called.digest}\ntext: 财务部门已改用另一个词。\n`).domain[0].status, 'recorded');
  next.adopt();
  const path = whole.tree.items.find(row => row.title === '归还申请').path;
  assert.doesNotMatch(next.git('show', 'HEAD:' + path), /又称/);
  const { id, commit } = next.run(['doctor']).knowledge;
  assert.equal(next.call(['organize', '--request-file', '-'], JSON.stringify({ format: 'kb.organize/1', action: 'verify', target: id, base: commit })).body.reading.result, 'aligned');
});

test('one thing drafted twice under two names becomes one object that is found by both', () => {
  const said = { 'rules.md': '# 办法\n收取押金后开押金收据，编号与押金登记一致。\n工具完好时凭押金收据退押金。\n', 'desk.md': '# 手册\n居民来还工具时先收保证条，对上编号再验工具。\n没有保证条的，核对姓名后可以补办。\n', 'shelf.md': '# 架位\n借出架只收附有保证条的工具。\n' };
  const f = open(said, '整理押金', { domain: { review: 'kb-review', spaces: ['公司A'] } });
  const send = body => f.call(['write', f.task, '--request-file', '-'], body.replace('AT', f.at())).body;
  const prose = (head, ...parts) => send(`format: kb.prose/1\nat: AT\n${head}\nkind: document\n` + parts.map(([title, text, at, more = '']) => `\n## ${title}\n${text}\n依据 ${at}\n${more}`).join(''));
  const about = name => 'type: BusinessObject\nname: ' + name;
  assert.equal(prose(about('押金收据'), ['开具', '收取押金后开押金收据，编号与押金登记一致。', 'rules.md#L2'], ['退还', '工具完好时凭押金收据退押金。', 'rules.md#L3']).result, 'saved');
  assert.equal(prose(about('保证条'), ['归还', '居民来还工具时先收保证条，对上编号再验工具。', 'desk.md#L2'], ['补办', '没有保证条的，核对姓名后可以补办。', 'desk.md#L3']).result, 'saved');
  const shelf = prose(about('借出架'), ['收存', '借出架只收附有保证条的工具。', 'shelf.md#L2', '用到 保证条\n']);
  assert.equal(shelf.result, 'saved', JSON.stringify(shelf.items));
  const drop = '## w withdraw\ntarget: 保证条\nbasis: desk.md#L2\nreason: 与押金收据是同一张条\n';
  const kept = send('request: early\nat: AT\nmode: apply\n' + drop).items[0];
  assert.deepEqual([kept.status, /借出架/u.test(kept.reason)], ['unsupported', true], 'what others say about it is not lost with it: ' + kept.reason);
  assert.equal(prose('target: 押金收据', ['归还', '居民来还工具时先收押金收据，对上编号再验工具。', 'desk.md#L2'], ['补办', '没有押金收据的，核对姓名后可以补办。', 'desk.md#L3']).result, 'saved');
  assert.equal(send(`request: turn\nat: AT\nmode: apply\n## l replace\ntarget: ${shelf.items.at(-1).ref}\nto: 押金收据\nbasis: shelf.md#L2\n`).result, 'saved');
  assert.equal(send('request: drop\nat: AT\nmode: apply\n' + drop).result, 'saved');
  const named = send('request: name\nat: AT\nmode: apply\n## d domain\nkind: label\ntarget: 押金收据\nname: 保证条\ndomain-from: open\ndomain-until: open\nbasis: desk.md#L2\ntext: 编号都与押金登记一致，都凭它退押金。\n').domain[0];
  assert.deepEqual([named.status, named.assumed], ['recorded', undefined], 'a name needs no definition, and is tied to no sentence that happens to be there: ' + JSON.stringify(named));
  const ready = f.run(['prepare', f.task]);
  const objects = ready.changes.added.map(row => row.after).filter(row => row.type === 'BusinessObject');
  assert.deepEqual([objects.map(row => row.name).sort(), objects.find(row => row.name === '押金收据').claims.length, ready.domain.length], [['借出架', '押金收据'], 4, 1], JSON.stringify(ready.domainHeld));
});
