import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageAccess } from '../scripts/package-access.mjs';
import { library } from './fixtures/v311/author.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb314-'));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
const access = join(base, 'access');
mkdirSync(access);
execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', packageAccess(join(base, 'build')), '-C', access]);
const { assemble, dispatch, installation, installationV2, readerV2 } = await import(pathToFileURL(join(access, 'kit/api/access.mjs')).href);

const page = (id, name, texts, { uses = [], ...more } = {}) => ({ id, type: 'Scenario', name, evidence: ['E1'],
  claims: Object.entries(texts).map(([key, text]) => ({ id: key, kind: 'observation', scope: '对象', text, evidence: ['E1'] })),
  links: uses.map(to => ({ id: 'to-' + to, rel: 'uses', to, evidence: ['E1'] })), ...more });
const pass = { who: '礼堂通行卡办理只面向布展人员。', leave: '搬运车辆必须当天驶离。', pickup: '乐器托管期间取琴的，凭托管单临时放行。' };
const records = [
  { id: 'E1', type: 'Evidence', name: '受控来源定位', source: 'source.a', version: 'v1', location: 'a'.repeat(64), digest: 'b'.repeat(64), scope: '按版本回读' },
  page('S.keep', '乐器托管', { mark: '乐器托管必须登记琴号。', broken: '交接时发现琴弦缺失的，当面写明。' }, { uses: ['C.check'], aliases: ['instrument storage'] }),
  page('S.fee', '乐器托管费', { month: '乐器托管费按月结算。' }),
  page('S.pass', '礼堂通行卡办理', pass, { aliases: ['hall pass'] }),
  page('S.key', '钥匙领用', { sign: '钥匙领用须部门签字。' }, { uses: ['C.check'] }),
  { ...page('C.check', '身份核对', { refuse: '证件与本人不符时退回。' }), type: 'Capability' },
];

/** Both ports of the installed read-only package over one K. The current port reads a sealed index, the earlier one the K itself. */
async function reading(rows = records) {
  const f = await library(rows);
  const snapshots = [];
  const bind = (rest = {}) => {
    writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({ format: 1, targets: [{ id: 'shared', root: f.knowledge, ref: 'refs/heads/main' }] }));
    writeFileSync(join(access, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey: 'a'.repeat(64),
      targets: [{ id: 'shared', audience: 'staff', current: snapshots.at(-1).snapshot, snapshots, ...rest }] }));
  };
  const seal = () => {
    const output = join(f.root, 'formal-' + snapshots.length + '.sqlite');
    const built = spawnSync(process.execPath, [join(f.workspace, 'kit/cli/kb-index.mjs')], { cwd: base, encoding: 'utf8',
      input: JSON.stringify({ root: f.knowledge, ref: 'refs/heads/main', target: 'shared', audience: 'staff', output }) });
    assert.equal(built.status, 0, built.stdout + built.stderr);
    const { snapshot, knownAt } = JSON.parse(built.stdout);
    snapshots.push({ snapshot, path: output, knownAt });
    bind();
  };
  seal();
  const state = {};
  const ask = (v, more, { domain, deny } = {}) => {
    // The earlier port is the one that answers from K. Its installation has no sealed index.
    if (v === 1) rmSync(join(access, 'kb.reading.json'), { force: true });
    const whole = installation(access);
    // The host may withhold one piece of evidence after the page that cites it was read.
    const send = !deny ? whole : Object.assign(q => q.op === 'read' && q.ref.endsWith('/' + deny) ?
      { ...q, status: 'denied', items: [], gaps: [], snapshot: null } : whole(q), { visiblePage: whole.visiblePage });
    send.binding = () => state.binding;
    const input = { v: 'kb.consume/' + v, requestId: 'r', target: 'shared', op: 'prepare', goal: '乐器托管', scope: [], changes: [], ...more };
    const answer = domain ? dispatch(input, send, readerV2(installationV2(access)), domain) : assemble(send, v === 2 ? installationV2(access) : undefined)(input);
    if (v === 1) bind();
    const must = answer.findings.filter(row => row.required).map(row => row.rule.ref.slice(row.rule.ref.indexOf('/') + 1).replace(/@\d+$/u, '')).sort();
    const { candidates: shown, unconfirmed } = answer.findings.find(row => row.starts) ?? {};
    return { answer, must, shown, unconfirmed };
  };
  return { f, ask, bind, seal, state, snapshots, head: () => f.git('rev-parse', 'HEAD').trim() };
}
const change = (item, joins) => [{ kind: '流程', item, from: '现行', to: '增加移动端', ...(joins && { joins }) }];
const own = ['S.keep/broken', 'S.keep/mark'];
const others = ['S.pass/who', 'S.pass/leave', 'S.fee/month'];
const has = (row, refs) => refs.every(ref => row.must.includes(ref));
const free = (row, refs) => refs.every(ref => !row.must.includes(ref));
const included = [{ use: 'S.keep', state: '包含', owner: '专业应用', reason: '仅涉及托管' }];
// A registered use that nobody has decided about is read again with its own rules. That was so before.
const settled = ref => ref !== 'S.key/sign';
const kit = await reading();

for (const v of [1, 2]) test('kb.consume/' + v + ' asks the same of a task however its question is put', () => {
  for (const more of [{ changes: change('S.keep', []) }, { changes: change('S.keep', []), scope: included }, { scope: included }]) {
    const plain = kit.ask(v, more);
    assert.ok(has(plain, own), JSON.stringify(plain));
    for (const goal of ['乐器托管怎样办理', '如何办理乐器托管', '乐器托管需要什么', 'Instrument Storage 怎样办理']) {
      const row = kit.ask(v, { ...more, goal });
      assert.deepEqual(row.must.filter(ref => ref !== 'S.pass/pickup'), plain.must.filter(ref => ref !== 'S.pass/pickup'), goal);
      assert.ok(free(row, others), goal + JSON.stringify(row.must));
      assert.equal(row.unconfirmed, undefined);
    }
    // What another object says about this one is an exception to it. That clause comes alone, and the rest stays in sight.
    const row = kit.ask(v, { ...more, goal: '乐器托管怎样办理' });
    assert.ok(has(row, ['S.pass/pickup']), JSON.stringify(row.must));
    assert.deepEqual(row.shown.items.find(item => item.id === 'S.pass'),
      { id: 'S.pass', ...(v === 2 && { ref: kit.head() + '/S.pass' }), name: '礼堂通行卡办理', brought: 1 });
    assert.match(row.shown.note, /joins/u);
    assert.ok(!row.answer.gaps.some(gap => /候选|字面/u.test(gap)), 'a candidate is no gap of the task');
  }
});

for (const v of [1, 2]) test('kb.consume/' + v + ' keeps a way to every object the task may mean', () => {
  // Alone, both by name, one by a name in another language, or taken from the candidates.
  assert.ok(has(kit.ask(v, { goal: '礼堂通行卡办理' }), ['S.pass/who', 'S.pass/leave']));
  for (const more of [{ goal: '乐器托管和礼堂通行卡办理一起改' }, { goal: '乐器托管和 hall pass 一起改' }, { changes: change('S.keep', ['S.pass']) }]) {
    const row = kit.ask(v, { changes: change('S.keep', []), ...more });
    assert.ok(has(row, [...own, 'S.pass/who', 'S.pass/leave']), JSON.stringify([more, row.must]));
  }
  // A longer name is another object, asked for or not.
  const fee = kit.ask(v, { goal: '乐器托管费怎样办理' });
  assert.ok(has(fee, ['S.fee/month']) && free(fee, [...own, 'S.pass/who']), JSON.stringify(fee.must));
  assert.ok(fee.shown.items.some(item => item.id === 'S.keep'));
  // The other user of the same ability is still one of the uses to decide about.
  const { answer } = kit.ask(v, { changes: change('S.keep', []) });
  assert.ok((v === 2 ? answer.registration.scope : answer.findings).some(row => row.use === 'S.key'));
  // What the knowledge rests on is not something a task is about.
  assert.ok(!kit.ask(v, { goal: '乐器托管 受控来源定位' }).shown?.items.some(item => item.id === 'E1'));
  // An identity alone, and a change this knowledge has never heard of.
  assert.ok(has(kit.ask(v, { goal: '改 S.keep' }), own));
  const words = kit.ask(v, { goal: '怎样办理', changes: change('自助柜', []) });
  assert.ok(has(words, ['S.pass/who', 'S.pass/leave']) && words.unconfirmed === true && !words.shown, JSON.stringify(words.must));
  assert.deepEqual(kit.ask(v, { goal: 'zzz' }).must, []);
});

test('a later check asks for what was registered, no less and not the rest of a page one clause came from', async () => {
  const k = await reading();
  const actual = { revision: '1', purpose: 'requirement', content: '乐器托管增加移动端。' };
  for (const [v, more] of [[1, { changes: change('S.keep', []) }], [2, { changes: change('S.keep', []) }], [2, {}]]) {
    k.state.binding = undefined;
    const goal = '乐器托管怎样办理';
    const first = k.ask(v, { ...more, goal });
    const registration = v === 2 ? first.answer.registration : { knowledge: { target: 'shared', snapshot: first.answer.snapshot, starts: first.answer.findings.find(row => row.starts).starts }, scope: [], changes: more.changes, items: [],
      rules: first.answer.findings.filter(row => row.required).map(row => row.rule) };
    const again = op => k.ask(v, { ...more, goal, op, actual, ...(op === 'verify' && { stage: 'artifact' }), ...(v === 2 ? { task: 'T' } : { registration }) });
    k.state.binding = { task: 'T', at: '2026-08-01', registration };
    for (const op of ['verify', 'receive']) {
      assert.deepEqual(again(op).must.filter(settled), first.must.filter(settled), v + op);
    }
    // A registration made before this rule keeps everything it promised.
    const extra = k.ask(v, { goal: '礼堂通行卡办理' }).answer.findings.filter(row => row.required).map(row => row.rule);
    const { target, snapshot } = registration.knowledge;
    k.state.binding.registration = { ...registration, knowledge: { target, snapshot }, rules: [...registration.rules.filter(rule => !rule.ref.includes('S.pass')), ...extra] };
    const older = v === 2 ? again('receive') : k.ask(1, { ...more, goal, op: 'receive', actual, registration: k.state.binding.registration });
    assert.ok(has(older, ['S.pass/who', 'S.pass/leave', ...own]), JSON.stringify(older.must));
  }
});

test('an entry of the domain model settles the task, before and after it is registered', async () => {
  const k = await reading();
  const ref = k.head() + '/S.keep';
  const via = { op: 'lookup', name: '寄存' };
  const domain = q => ({ domainV: 1, requestId: q.requestId, op: q.op, target: q.target, snapshot: q.snapshot, status: 'ok', gaps: [],
    coverage: { state: 'complete', scope: 'lookup' }, items: [{ id: 'S.keep', ref, name: '乐器托管', matched: [] }] });
  const goal = '怎样办理';
  const first = k.ask(2, { goal, domainStarts: [{ ref, via }] }, { domain });
  assert.ok(has(first, [...own, 'S.pass/pickup']) && free(first, others), JSON.stringify(first.must));
  k.state.binding = { task: 'T', at: '2026-08-01', registration: first.answer.registration };
  const later = k.ask(2, { goal, op: 'receive', task: 'T', actual: { revision: '1', purpose: 'requirement', content: '正文' } });
  assert.deepEqual(later.must.filter(settled), first.must);
});

test('another version and another reader are asked again', async () => {
  const k = await reading();
  const more = { goal: '乐器托管怎样办理', changes: change('S.keep', []) };
  const before = k.ask(2, more);
  k.f.save(page('S.pass', '礼堂通行卡办理', { ...pass, lost: '卡片遗失须当天挂失。', night: '夜间乐器托管须另行预约。' }));
  k.f.commit();
  k.seal();
  const now = k.ask(2, more), then = k.ask(2, { ...more, snapshot: k.snapshots[0].snapshot });
  assert.deepEqual(now.must, [...before.must, 'S.pass/night'].sort());
  assert.deepEqual(then.must, before.must);
  // Someone who may not open the page is not told that it was found.
  k.bind({ allowed: ['S.keep', 'C.check', 'S.key', 'E1'] });
  const limited = k.ask(2, more);
  assert.ok(has(limited, own) && !/S\.pass|通行卡/u.test(JSON.stringify(limited.answer)), JSON.stringify(limited.must));
});

const about = (id, name, more, text = '办理时逐项核对。') => { const row = page(id, name, { a: text, b: '办理须当日完成。' });
  return { ...row, claims: row.claims.map((claim, i) => i ? claim : { ...claim, ...more }) }; };
const rule = (id, name, controls, texts) => ({ ...page(id, name, texts), type: 'BusinessRule', controls, event: '办理', stage: '受理' });

test('what is registered as resting on a start comes with it, and brings nothing of its neighbours', async () => {
  const crowd = Object.fromEntries(Array.from({ length: 6 }, (_, i) => ['r' + i, `第${i}项须当面确认。`]));
  const k = await reading([...records.map(row => row.id === 'S.keep' ? { ...row, fields: [{ id: 'deposit', name: '押金', value: 20, kind: 'observation', scope: '对象', evidence: ['E1'] }] } : row),
    about('S.after', '补打办理', { depends_on: ['S.keep/mark'] }), about('S.free', '减免办理', { when: { use: 'S.keep' } }), about('S.back', '退还办理', { depends_on: ['S.keep.押金'] }),
    { ...page('S.night', '夜间办理', { a: '次日补录。' }), links: [{ id: 'l', rel: 'constrains', to: 'S.keep', evidence: ['E1'] }] },
    { ...page('S.see', '说明办理', { a: '办理完毕须锁门。' }), links: [{ id: 'l', rel: 'references', to: 'S.keep', evidence: ['E1'] }] },
    page('S.vip', '贵宾办理', { free: '贵宾免登记。', gift: '办理后赠弦一根。' }),
    { id: 'D.vip', type: 'Decision', name: '贵宾优先办理决定', status: 'approved', scope: '对象', authority: '批准方', from: '2026-01-01', evidence: ['E1'], over: 'S.vip/free', under: ['S.keep/mark'], when: { always: true } },
    rule('R.pass', '通行卡办理规则', 'S.pass', { ...crowd, ex: '乐器托管期间取琴的，凭单放行。' }), rule('R.fee', '通行卡收费标准', 'S.pass', { fee: '押金二十元。' })]);
  for (const v of [1, 2]) {
    const row = k.ask(v, { goal: '乐器托管怎样办理', changes: change('S.keep', []) });
    assert.ok(has(row, [...own, 'S.after/a', 'S.free/a', 'S.back/a', 'S.night/a', 'S.vip/free', 'R.pass/ex']), v + JSON.stringify(row.must));
    assert.ok(free(row, ['R.pass/r0', 'R.fee/fee', ...others]), v + JSON.stringify(row.must));
  }
  // To refer to an object is not to rest on it.
  assert.ok(free(k.ask(2, { goal: '乐器托管怎样办理', changes: change('S.keep', []) }), ['S.see/a']));
  // The order between the two is read from the registered decision, whether or not the question led to the other one.
  assert.ok(has(k.ask(2, { goal: 'zzz', changes: change('S.keep', []) }), [...own, 'S.vip/free']));
  assert.ok(has(k.ask(2, { goal: '怎样办理', changes: change('S.keep.押金', []) }), ['S.back/a']));
});
test('an object that refers to a start says when it does not apply, whatever words the question used', async () => {
  const refers = to => ({ links: [{ id: 'l', rel: 'references', to, evidence: ['E1'] }] });
  const k = await reading([...records,
    page('S.dry', '受潮烘干', { not: '琴弦受潮的，即使客人说要乐器托管，也走烘干，不收托管单。', day: '烘干当天取回。' }, refers('S.keep')),
    page('S.tag', '挂牌', { a: '挂牌写明姓名。' }, refers('S.keep')), page('S.old', '旧琴回收', { a: '乐器托管满一年无人取的，转旧琴回收。' })]);
  const actual = { revision: '1', purpose: 'requirement', content: '正文' };
  const changes = change('S.keep', []);
  for (const v of [1, 2]) for (const goal of ['zzz', 'instrument storage', '乐器托管', '乐器托管怎样办理']) {
    assert.ok(has(k.ask(v, { goal, changes }), [...own, 'S.dry/not']), v + goal);
  }
  const first = k.ask(2, { goal: 'zzz', changes });
  // Only what is about the start comes along. A page nobody registered a reference from is still up to the search.
  assert.deepEqual(first.must, [...own, 'C.check/refuse', 'S.dry/not'].sort());
  assert.equal(first.shown, undefined);
  k.state.binding = { task: 'T', at: '2026-08-01', registration: first.answer.registration };
  for (const more of [{ op: 'verify', stage: 'artifact' }, { op: 'receive' }]) assert.deepEqual(k.ask(2, { goal: 'zzz', changes, task: 'T', actual, ...more }).must.filter(settled), first.must);
  // What an earlier version registered without this clause is checked as it was registered.
  const { target, snapshot } = first.answer.registration.knowledge;
  k.state.binding.registration = { ...first.answer.registration, knowledge: { target, snapshot }, rules: first.answer.registration.rules.filter(row => !row.ref.includes('S.dry')) };
  const older = k.ask(2, { goal: 'zzz', changes, task: 'T', actual, op: 'receive' });
  assert.ok(free(older, ['S.dry/not']) && has(older, own), JSON.stringify(older.must));
  k.bind({ allowed: ['S.keep', 'C.check', 'S.key', 'E1'] });
  const limited = k.ask(2, { goal: 'zzz', changes });
  assert.ok(has(limited, own) && !/S\.dry|受潮|烘干/u.test(JSON.stringify(limited.answer)), JSON.stringify(limited.answer.gaps));
});
test('a start that is one clause keeps what governs its object, and what was registered before starts were kept is followed', async () => {
  const actual = { revision: '1', purpose: 'requirement', content: '正文' };
  const late = rule('R.seal', '封条核验', 'S.keep', { seal: '封条破损不收。' });
  const k = await reading([...records, rule('R.more', '补录办理规则', 'S.keep', { r: '办理时补录琴号。' }), rule('R.pass', '通行卡办理规则', 'S.pass', { ex: '乐器托管期间取琴的，凭单放行。', other: '办理须出示通行卡。' }),
    about('S.after', '补打办理', { effect: { before: ['S.keep/mark', 'S.after/a'] } }), about('S.copy', '续存办理', { effect: { state: { copy: 'S.keep.押金' } } }),
    about('S.paid', '减免办理', { approval: { uses: ['S.keep'] } })]
    .map(row => row.id === 'S.keep' ? { ...row, fields: [{ id: 'deposit', name: '押金', value: 20, kind: 'observation', scope: '对象', evidence: ['E1'] }] } : row));
  const receive = (registration, more) => {
    k.state.binding = { task: 'T', at: '2026-08-01', registration };
    return k.ask(2, { task: 'T', actual, op: 'receive', changes: [], ...more });
  };
  // Orders, copied values and approvals are registered ties as well.
  const whole = k.ask(2, { goal: '乐器托管怎样办理', changes: change('S.keep', []) });
  assert.ok(has(whole, ['S.after/a', 'S.copy/a', 'S.paid/a', 'R.pass/ex']) && free(whole, ['S.after/b', 'R.pass/other']), JSON.stringify(whole.must));
  const clause = k.ask(2, { goal: '怎样办理', changes: change('S.keep/mark', []) });
  const { registration } = clause.answer;
  assert.ok(has(clause, ['S.keep/mark', 'R.more/r']) && free(clause, others), JSON.stringify(clause.must));
  // The receiver may not repeat the change. The clause is still what the task started from.
  assert.ok(free(receive(registration, { goal: '怎样办理' }), others));
  assert.deepEqual(receive(whole.answer.registration, { goal: '乐器托管怎样办理', changes: change('S.keep', []) }).must.filter(settled), whole.must);
  // Continued from a registration without starts that holds one clause: what is registered as a start was read as one.
  k.state.binding = { task: 'T', at: '2026-08-01', registration: { ...registration, knowledge: { target: 'shared', snapshot: registration.knowledge.snapshot } } };
  const again = k.ask(2, { goal: '怎样办理', changes: change('S.keep/mark', []), task: 'T' });
  assert.deepEqual(receive(again.answer.registration, { goal: '怎样办理' }).must.filter(settled), again.must.filter(settled));
  const { target, snapshot } = registration.knowledge;
  const wide = k.ask(2, { goal: '乐器托管和礼堂通行卡办理一起改' }).answer.registration;
  k.state.binding = { task: 'T', at: '2026-08-01', registration: { ...wide, knowledge: { target, snapshot } } };
  const resumed = k.ask(2, { goal: '核对办理设计', task: 'T' });
  assert.deepEqual(receive(resumed.answer.registration, { goal: '核对办理设计' }).must.filter(ref => settled(ref) && !resumed.must.includes(ref)), []);
  k.f.save(late, page('S.pass', '礼堂通行卡办理', { ...pass, lost: '卡片遗失须当天挂失。' }, { aliases: ['hall pass'] }));
  k.f.commit();
  k.seal();
  assert.ok(has(k.ask(2, { goal: '怎样办理', changes: change('S.keep/mark', []) }), ['R.seal/seal']));
  assert.ok(has(receive(registration, { goal: '怎样办理', changes: change('S.keep/mark', []) }), ['R.seal/seal']));
  assert.ok(has(receive(registration, { goal: '怎样办理' }), ['R.seal/seal']));
  for (const held of [{ ...wide, knowledge: { target, snapshot } }, resumed.answer.registration]) assert.ok(has(receive(held, { goal: '核对办理设计' }), ['S.pass/lost']));
});

test('names are recognised where they are written and what was left out stays in sight', async () => {
  const k = await reading([...records, page('S.app', 'App 寄存', { a: 'App寄存须扫码。' }), page('S.string', '琴弦更换办理', { swap: '更换前先登记原状。' }),
    ...Array.from({ length: 24 }, (_, i) => page('S.m' + i, '办理事项' + i, { a: '乐器托管单须随附。', b: '当日办理。' }))]);
  for (const v of [1, 2]) {
    for (const item of ['乐器托管', 'Instrument Storage']) {
      const row = k.ask(v, { goal: '怎样办理', changes: change(item, []) });
      assert.ok(has(row, own) && free(row, others) && !row.unconfirmed, v + JSON.stringify(row.must));
    }
    const pending = k.ask(v, { goal: 'instrument storage 怎样办理', scope: [{ ...included[0], state: '待定' }] });
    assert.ok(has(pending, own) && free(pending, others), v + JSON.stringify(pending.must));
    assert.ok(has(k.ask(v, { goal: 'App寄存和乐器托管怎样办理' }), ['S.app/a', ...own]));
    const { shown } = k.ask(v, { goal: '乐器托管怎样办理', changes: change('S.keep', []) });
    assert.ok(shown.total > 20 && shown.items.length === 20 && shown.items.some(item => item.id === 'S.string'), JSON.stringify(shown.items));
    assert.match(shown.note, /最多列 20 个/u);
  }
});

test('a later check starts from the objects the task started from', async () => {
  const actual = { revision: '1', purpose: 'requirement', content: '正文' };
  const one = { pickup: pass.pickup };
  for (const v of [1, 2]) for (const [prepared, goal, added] of [
    [{ goal: '乐器托管和礼堂通行卡办理一起改', changes: change('S.keep', []) }, '核对办理设计', ['S.pass/lost']],
    [{ goal: '怎样办理', changes: change('自助柜', []) }, '怎样办理', ['S.guest/g', 'S.pass/lost']],
    [{ goal: '怎样办理', changes: change('S.keep/mark', []) }, '怎样办理', []],
  ]) {
    const k = await reading(records.map(row => row.id === 'S.pass' ? page('S.pass', '礼堂通行卡办理', one) : row));
    const first = k.ask(v, prepared);
    const { starts, unconfirmed } = first.answer.findings.find(row => row.starts);
    const registration = v === 2 ? first.answer.registration : { knowledge: { target: 'shared', snapshot: first.answer.snapshot, starts, ...(unconfirmed && { unconfirmed }) }, scope: [], changes: prepared.changes, items: [],
      rules: first.answer.findings.filter(row => row.required).map(row => row.rule) };
    k.f.save(page('S.pass', '礼堂通行卡办理', { ...one, lost: '卡片遗失须当天挂失。' }), page('S.guest', '访客办理', { g: '访客须有人陪同。' }));
    k.f.commit();
    k.seal();
    k.state.binding = { task: 'T', at: '2026-08-01', registration };
    const later = k.ask(v, { ...prepared, goal, op: 'receive', actual, ...(v === 2 ? { task: 'T' } : { registration }) });
    assert.deepEqual(later.must.filter(ref => settled(ref) && !first.must.includes(ref)), added, v + JSON.stringify(later.must));
    if (v === 2) assert.deepEqual(later.answer.check.reopen.map(row => row.where).filter(where => added.some(ref => where.includes(ref))).length, added.length);
  }
});

test('nothing in the candidates tells of a clause this reader may not see', async () => {
  const hidden = { ...records[0], id: 'E2', name: '另一处来源' };
  const k = await reading([...records.map(row => row.id !== 'S.pass' ? row : { ...row, claims: row.claims.map(claim => claim.id === 'pickup' ? { ...claim, evidence: ['E2'] } : claim) }), hidden]);
  const more = { goal: '乐器托管怎样办理', changes: change('S.keep', []) };
  assert.equal(k.ask(1, more).shown.items.find(item => item.id === 'S.pass').brought, 1);
  const { must, shown, answer } = k.ask(1, more, { deny: 'E2' });
  assert.ok(!must.includes('S.pass/pickup') && !JSON.stringify(answer).includes('取琴'));
  assert.deepEqual(shown.items.find(item => item.id === 'S.pass'), { id: 'S.pass', name: '礼堂通行卡办理' });
});
