import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { packageAccess } from '../scripts/package-access.mjs';
import { open } from './fixtures/v311/author.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb311-uses-'));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
const access = join(base, 'access');
mkdirSync(access);
execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', packageAccess(join(base, 'build')), '-C', access]);

/** Someone who only holds the read-only package, asking about the entry in ordinary words. */
function reader({ knowledge }) {
  writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({ format: 1, targets: [{ id: 'shared', root: knowledge, ref: 'refs/heads/main' }] }));
  return request => {
    const { stdout, error } = spawnSync(process.execPath, [join(access, 'kit/cli/kb-access.mjs')], { cwd: access, encoding: 'utf8',
      input: JSON.stringify({ requestId: 'reader', target: 'shared', ...request }) });
    assert.ifError(error);
    return JSON.parse(stdout);
  };
}

let indexes = 0;
/** The same package reading a sealed index of the merged K, as an installed application would. */
function sealed({ workspace, knowledge, root }, allowed) {
  const output = join(root, 'formal-' + ++indexes + '.sqlite');
  const built = spawnSync(process.execPath, [join(workspace, 'kit/cli/kb-index.mjs')], { cwd: root, encoding: 'utf8',
    input: JSON.stringify({ root: knowledge, ref: 'refs/heads/main', target: 'shared', audience: 'staff', output }) });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const { snapshot, knownAt } = JSON.parse(built.stdout);
  writeFileSync(join(access, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey: 'a'.repeat(64),
    targets: [{ id: 'shared', audience: 'staff', current: snapshot, snapshots: [{ snapshot, path: output, knownAt }], ...(allowed && { allowed }) }] }));
}

const notice = '巡检登记\n巡检登记使用读数核对。\n读数核对发现表号不符时退回，表号相符时进入归档。\n班组名单\n读数核对与班组名单各自维护。\n';
const entry = { type: 'Scenario', name: '巡检登记', kind: 'document' };
const checked = { type: 'Capability', name: '读数核对', kind: 'document' };
const [entryText, checkedText] = ['## 办理\n巡检登记使用读数核对。\n依据 notice.md#L1-L2\n', '## 条件\n读数核对发现表号不符时退回，表号相符时进入归档。\n依据 notice.md#L2-L3\n'];
const prepared = f => f.run(['prepare', f.task, '--summary']);
const uses = f => f.git('grep', '-h', 'rel: uses', 'HEAD', '--', 'kb').trim().split('\n').length;

test('a condition that only the other object states is reported, and one related line brings it to the reader', () => {
  const answers = [false, true].map(related => {
    const f = open({ 'notice.md': notice }, '说明巡检登记的规则');
    // The other end is not there yet: that one line waits, the text is saved.
    const first = f.write(entry, entryText + '用到 读数核对\n').body;
    assert.deepEqual(first.items.map(row => row.status), ['saved', 'saved', 'needs_evidence']);
    assert.match(first.items[2].reason, /不影响其他各项.*用于/u);
    assert.equal(f.write(checked, checkedText).body.result, 'saved');
    const shown = prepared(f);
    assert.deepEqual(shown.unwritten.unlinked, [{ from: '巡检登记', to: '读数核对', at: 'notice.md#L1-L2',
      text: '巡检登记使用读数核对。', missing: '读数核对发现表号不符时退回，表号相符时进入归档。' }]);
    assert.match(shown.next, /unwritten/u);
    if (related) {
      // Told from either end it stays one relation.
      const told = f.write({ target: '巡检登记' }, '## 用途\n依据 notice.md#L1-L2\n用到 读数核对\n').body;
      assert.deepEqual(told.items.map(row => row.status), ['saved']);
      assert.equal(prepared(f).unwritten, undefined);
      const again = f.write({ target: '读数核对' }, '## 用途\n依据 notice.md#L2-L2\n用于 巡检登记\n').body.items[0];
      assert.deepEqual([again.status, again.ref], ['unchanged', told.items[0].ref]);
      // Withdrawn once it is gone, and the same question comes back.
      const gone = f.call(['write', f.task, '--request-file', '-'], ['request: gone-1', 'at: ' + f.at(), 'mode: apply', '## gone withdraw',
        'target: ' + again.ref, 'reason: 误记', 'basis: notice.md#L2-L2'].join('\n') + '\n').body;
      assert.equal(gone.result, 'saved', JSON.stringify(gone));
      assert.equal(prepared(f).unwritten?.unlinked?.length, 1);
      assert.equal(f.write({ target: '巡检登记' }, '## 用途\n依据 notice.md#L1-L2\n用到 读数核对\n').body.result, 'saved');
    } else {
      assert.equal(f.write({ target: '读数核对' }, '## 名单\n读数核对与班组名单各自维护。\n依据 notice.md#L5-L5\n').body.result, 'saved');
      assert.equal(prepared(f).unwritten?.unlinked, undefined, 'the author read it and went on, so it is not asked again');
    }
    f.adopt();
    const ask = reader(f);
    const context = ask({ v: 1, op: 'context', question: '新增巡检登记入口' });
    const professional = ask({ v: 'kb.consume/1', op: 'prepare', goal: '新增巡检登记自助入口', scope: [],
      changes: [{ kind: '入口', item: 'new-entry', from: '没有', to: '新增', joins: [] }] });
    // The sealed index answers the same three questions. Nobody has to name the other object first.
    sealed(f);
    for (const purpose of [undefined, 'explain', 'learn']) {
      const got = ask({ v: 'kb.consume/2', op: 'prepare', goal: '新增巡检登记入口', scope: [], changes: [], ...(purpose && { purpose }) });
      const told = got.findings.filter(row => row.rule?.text === '读数核对发现表号不符时退回，表号相符时进入归档。').map(row => row.rule);
      assert.equal(told.length, related ? 1 : 0, purpose + JSON.stringify(got));
      if (!related) continue;
      // It is a cited statement at its version. The relation made neither a rule nor a choice of it.
      const { evidence } = got.findings.find(row => row.starts);
      assert.ok(told[0].evidence.length && told[0].evidence.every(ref => evidence.some(row => row.member.ref === ref)));
      assert.deepEqual([told[0].structured, told[0].status, told[0].effective], [false, 'document_only', undefined]);
      assert.deepEqual(got.findings.filter(row => row.use).map(row => row.state), ['待定']);
      assert.ok(got.gaps.includes('未能定位结构化作用点，原位条款仅供补查'));
    }
    return { related: related && uses(f), reached: JSON.stringify(context).includes('表号不符时退回'),
      brought: JSON.stringify(professional).includes('表号不符时退回'), status: professional.status, keys: Object.keys(context) };
  });
  assert.deepEqual(answers.map(({ related, reached, brought }) => ({ related, reached, brought })),
    [{ related: false, reached: false, brought: false }, { related: 1, reached: true, brought: true }], JSON.stringify(answers));
});

test('names that meet in one sentence are asked about only when a reader would really miss a condition', () => {
  const f = open({ 'notice.md': notice + '读数核对办法\n读数核对办法由站长保管，遗失时补发。\n', 'other.md': '抄表\n抄表按月进行。\n抄表误差超过两格时重抄。\n' }, '说明巡检登记的规则');
  const asked = () => prepared(f).unwritten?.unlinked?.map(row => row.from + ' > ' + row.to) ?? [];
  // Both sections in one object: whoever finds it gets both.
  assert.equal(f.write(entry, entryText + '\n' + checkedText).body.result, 'saved');
  assert.deepEqual(asked(), []);
  // The longer name is the one that is meant, a plain statement has no condition to miss, and a guess is not knowledge yet.
  assert.equal(f.write({ type: 'BusinessObject', name: '读数核对办法', kind: 'document' }, '## 保管\n读数核对办法由站长保管，遗失时补发。\n依据 notice.md#L6-L7\n').body.result, 'saved');
  assert.equal(f.write({ type: 'BusinessObject', name: '班组名单', kind: 'document' }, '## 维护\n班组名单另行维护，读数核对不改它。\n依据 notice.md#L4-L5\n').body.result, 'saved');
  assert.equal(f.write({ target: '班组名单', kind: 'proposal' }, '## 猜测\n班组名单可能用于抄表。\n依据 notice.md#L4-L5\n').body.result, 'saved');
  assert.equal(f.write({ type: 'Capability', name: '抄表', kind: 'document' }, '## 重抄\n抄表误差超过两格时重抄。\n依据 other.md#L1-L3\n').body.result, 'saved');
  assert.deepEqual(asked(), []);
  // An entry written before still leans on what is only described later.
  assert.equal(f.write({ target: '巡检登记' }, '## 抄表\n巡检登记之前先完成抄表。\n依据 notice.md#L1-L2\n').body.result, 'saved');
  assert.deepEqual(asked(), ['巡检登记 > 抄表']);
});

test('one object used on two occasions keeps both occasions, each with its own basis, up to the professional reader', () => {
  const rows = ['领物交接由值守台办理。', '存柜检查先确认箱号。', '白班交接，仅外借件用存柜检查。', '夜班交接，所有件都用存柜检查，值守台停机时改为登记纸单。'];
  const occasions = [['白班外借件', 3], ['夜班所有件', 4]];
  const from = { target: '领物交接', line: '用到 存柜检查' }, to = { target: '存柜检查', line: '用于 领物交接' };
  const draft = (text, line, way) => '## 要求\n' + (text ? rows[line - 1] + '\n' : '') + '依据 counter.md#L' + line + '-L' + line + '\n' + way + '\n';
  for (const [way, text] of [[from, false], [to, true]]) {
    const f = open({ 'counter.md': rows.join('\n') + '\n' }, '说明领物交接的规则');
    assert.equal(f.write({ type: 'Scenario', name: '领物交接', kind: 'document' }, '## 办理\n' + rows[0] + '\n依据 counter.md#L1-L1\n').body.result, 'saved');
    assert.equal(f.write({ type: 'Capability', name: '存柜检查', kind: 'document' }, '## 检查\n' + rows[1] + '\n依据 counter.md#L2-L2\n').body.result, 'saved');
    const told = occasions.map(([scope, line]) => f.write({ target: way.target, scope, kind: 'document' }, draft(text, line, way.line)).body);
    assert.deepEqual(told.map(row => row.items.at(-1).status), ['saved', 'saved'], JSON.stringify(told));
    // The first occasion told again from the other end adds nothing.
    const other = way === from ? to : from;
    const again = f.write({ target: other.target, scope: occasions[0][0], kind: 'document' }, draft(false, 3, other.line)).body.items[0];
    assert.deepEqual([again.status, again.ref], ['unchanged', told[0].items.at(-1).ref]);
    f.adopt();
    assert.equal(uses(f), 2);

    const ask = reader(f);
    sealed(f);
    const proof = (ref, snapshot) => { const got = ask({ v: 1, op: 'evidence', ref, snapshot }); assert.ok(got.items?.length, JSON.stringify(got)); return true; };
    const professional = v => {
      const answer = ask({ v, op: 'prepare', goal: '新增领物交接办理入口', scope: [], changes: v === 'kb.consume/1' ?
        [{ kind: '入口', item: 'new-entry', from: '没有', to: '新增', joins: [] }] : [] });
      const refs = answer.findings.flatMap(row => row.rule ? [row.rule.ref ?? row.rule.id] : []);
      assert.equal(new Set(refs).size, refs.length, 'two reasons bring what is used once: ' + JSON.stringify(refs));
      const chosen = answer.findings.filter(row => row.relations);
      assert.equal(chosen.length, 1, 'the use is offered for one choice: ' + JSON.stringify(answer));
      return { relations: chosen[0].relations, snapshot: answer.snapshot };
    };
    for (const v of ['kb.consume/1', 'kb.consume/2']) {
      const { relations, snapshot } = professional(v);
      assert.deepEqual(relations.map(row => row.scope).sort(), ['夜班所有件', '白班外借件'].sort(), v + JSON.stringify(relations));
      const refs = relations.map(row => row.evidence);
      assert.ok(refs.every(row => row.length === 1 && /^[a-f0-9]{40}\//.test(row[0])) && refs[0][0] !== refs[1][0], JSON.stringify(refs));
      if (v === 'kb.consume/1') assert.ok(refs.every(row => proof(row[0], snapshot)), 'each basis can be opened at its version');
    }
    // Someone who may not open the basis of one occasion is not told that it exists, and still gets the rest.
    const { relations } = professional('kb.consume/2');
    const night = relations.find(row => row.scope === '夜班所有件');
    const bare = ref => ref.slice(41).split('/')[0];
    const every = f.git('ls-files', 'kb').trim().split('\n').map(path => path.slice(3, -3));
    const without = (goal, ...hidden) => {
      sealed(f, every.filter(id => !hidden.includes(id)));
      return JSON.stringify(ask({ v: 'kb.consume/2', op: 'prepare', goal, scope: [], changes: [] }));
    };
    const seen = without('新增领物交接办理入口，说明存柜检查', bare(night.evidence[0]));
    assert.ok(!seen.includes(night.scope) && !seen.includes(bare(night.evidence[0])), seen);
    if (way === from) assert.ok(seen.includes(rows[1]), 'what does not rest on it stays readable: ' + seen);
    // An object that may not be read is not brought in by the relation, and its number does not show either.
    const alone = without('新增领物交接办理入口', night.to);
    assert.ok(!alone.includes(night.to) && !alone.includes(rows[1]), alone);
    // Asking about what is used does not pull in everyone who uses it.
    if (way === from) assert.ok(!without('调整存柜检查').includes(rows[0]));
  }
});

test('two headings of one draft that lead to the same object stay two occasions, and further basis joins the same relation', () => {
  const rows = ['领物交接由值守台办理。', '存柜检查先确认箱号。', '白班交接，仅外借件用存柜检查。', '夜班交接，所有件都用存柜检查。'];
  const f = open({ 'counter.md': rows.join('\n') + '\n' }, '说明领物交接的规则');
  assert.equal(f.write({ type: 'Capability', name: '存柜检查', kind: 'document' }, '## 检查\n' + rows[1] + '\n依据 counter.md#L2-L2\n').body.result, 'saved');
  const part = (title, line) => '## ' + title + '\n' + rows[line - 1] + '\n依据 counter.md#L' + line + '-L' + line + '\n用到 存柜检查\n\n';
  const first = f.write({ type: 'Scenario', name: '领物交接', kind: 'document' }, '## 办理\n' + rows[0] + '\n依据 counter.md#L1-L1\n\n' + part('白班', 3) + part('夜班', 4)).body;
  assert.equal(first.result, 'saved', JSON.stringify(first));
  const links = () => f.run(['review', f.task, '--section', '/candidate']).review.records.find(row => row.key === 'claims').value.filter(row => row.form === 'link');
  assert.deepEqual(links().map(row => row.scope).sort(), ['夜班', '白班'].sort());
  assert.equal(f.write({ target: '领物交接', scope: '夜班', kind: 'document' }, '## 补充\n依据 counter.md#L2-L2\n用到 存柜检查\n').body.items[0].status, 'saved');
  // One occasion withdrawn leaves the other as it was.
  const day = links().find(row => row.scope === '白班');
  const gone = f.call(['write', f.task, '--request-file', '-'], ['request: gone-1', 'at: ' + f.at(), 'mode: apply', '## gone withdraw',
    'target: ' + first.items.find(row => row.id === 'use-1').ref, 'reason: 误记', 'basis: counter.md#L3-L3'].join('\n') + '\n').body;
  assert.equal(gone.result, 'saved', JSON.stringify(gone));
  assert.ok(day && links().every(row => row.scope === '夜班'));
  f.adopt();
  assert.equal(uses(f), 1, 'the added basis belongs to the relation that was there');
});

test('a relation line never takes text away, names one object, and is not told twice', () => {
  const rows = ['钥匙柜存放备用钥匙。', '采购与验收由同一组办理。', '钥匙柜在领用时用到采购、验收。', '用于 3 天以内的借阅，超过 3 天须另行审批。'];
  const f = open({ 'keys.md': rows.join('\n') + '\n' }, '说明钥匙柜的规则');
  const made = f.write({ type: 'Capability', name: '钥匙柜', kind: 'document' }, '## 用途\n备用钥匙有两种用途：\n- 用于 值班交接\n' + rows[3] + '\n依据 keys.md#L1-L4\n').body;
  assert.deepEqual(made.items.map(row => row.status), ['saved', 'saved'], JSON.stringify(made));
  const text = f.run(['review', f.task, '--section', '/candidate']).review.records.find(row => row.key === 'claims').value.find(row => row.form === 'claim').text;
  assert.ok(text.includes('- 用于 值班交接') && text.includes(rows[3]), text);
  for (const name of ['采购', '验收']) assert.equal(f.write({ type: 'Capability', name }, '## 办理\n' + rows[1] + '\n依据 keys.md#L2-L2\n').body.result, 'saved');
  // Two names on one line could just as well be one name, so nothing is connected by guessing.
  const relate = (title, others, head = {}) => f.write({ target: '钥匙柜', ...head }, '## ' + title + '\n依据 keys.md#L3-L3\n' + others.map(name => '用到 ' + name + '\n').join('')).body;
  const joined = relate('领用', ['采购、验收']);
  assert.deepEqual(joined.items.map(row => row.status), ['needs_evidence']);
  assert.match(joined.items[0].reason, /各写一行/u);
  assert.equal(f.write({ type: 'BusinessObject', name: '采购、验收' }, '## 领用\n' + rows[2] + '\n依据 keys.md#L3-L3\n').body.result, 'saved');
  assert.deepEqual(relate('领用', ['采购、验收', '采购', '钥匙柜']).items.map(row => row.status), ['saved', 'saved', 'unsupported']);
  // Two drafts whose headings name two occasions keep both. How the text is known makes no second relation.
  assert.equal(relate('夜间领用', ['采购']).result, 'saved');
  assert.equal(relate('夜间领用', ['采购'], { kind: 'document' }).items[0].status, 'unchanged');
  const asked = f.write({ target: '钥匙柜' }, '## 待核：是否也用到验收\n依据 keys.md#L3-L3\n用到 验收\n').body;
  assert.equal(asked.result, 'invalid_arguments');
  f.adopt();
  assert.equal(uses(f), 3);
  // A later task that says the same again changes nothing.
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', f.task], '补充说明').task;
  assert.equal(relate('夜间领用', ['采购']).items[0].status, 'unchanged');
  assert.equal(relate('停电时领用', ['采购']).items[0].status, 'saved');
  f.adopt();
  assert.equal(uses(f), 4);
});

test('what a task takes back and then tells again stays in K under its own number', () => {
  const rows = ['巡检登记时使用读数核对。', '读数核对发现表号不符时退回。', '夜间巡检登记也使用读数核对。'];
  const f = open({ 'n.md': rows.join('\n') + '\n' }, '说明巡检登记的规则');
  f.write({ type: 'Capability', name: '读数核对', kind: 'document' }, '## 不符\n' + rows[1] + '\n依据 n.md#L2-L2\n');
  assert.equal(f.write(entry, '## 办理\n' + rows[0] + '\n依据 n.md#L1-L1\n用到 读数核对\n').body.result, 'saved');
  f.adopt();
  const page = () => { const path = f.git('grep', '-l', 'name: 巡检登记', 'HEAD', '--', 'kb').trim().split('\n').find(row => !/evidence/iu.test(row)); return f.git('show', path); };
  const members = () => page().match(/^ +id: (?:claim|link)\.[0-9a-f]+/gmu).map(row => row.trim()).sort();
  const refs = () => [...new Set(JSON.stringify(f.run(['review', f.task])).match(/registered-(?:claim|link)-[0-9a-z-]+/gu))];
  const before = members();
  assert.equal(before.length, 2, page());
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', f.task], '补充说明').task;
  const back = (id, line) => f.call(['write', f.task, '--request-file', '-'], ['request: back-' + id, 'at: ' + f.at(), 'mode: apply', '## gone withdraw',
    'target: ' + id, 'reason: 误记', 'basis: n.md#L' + line + '-L' + line].join('\n') + '\n').body;
  // The other object's sentence is refused here, since it rests on another line.
  const own = refs().filter(id => back(id, 1).result === 'saved');
  assert.ok(own.length >= 2, own.join());
  const again = line => f.write({ target: '巡检登记', kind: 'document' }, '## 办理\n' + rows[0] + '\n依据 n.md#L' + line + '-L' + line + '\n用到 读数核对\n').body;
  const told = again(1);
  assert.deepEqual(told.items.map(row => row.status), ['saved', 'saved'], JSON.stringify(told));
  assert.match(told.items[0].reason, /恢复/u);
  assert.deepEqual(again(1).items.map(row => row.status), ['unchanged', 'unchanged']);
  // Another original for the same statement joins it.
  assert.equal(again(3).result, 'saved');
  f.adopt();
  assert.deepEqual(members(), before);
  // Reworded instead, the former wording does not quietly take its place.
  f.task = f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', f.task], '再次补充').task;
  const claim = JSON.stringify(f.run(['review', f.task])).match(/registered-claim-[0-9a-z-]+/u)[0];
  const changed = f.call(['write', f.task, '--request-file', '-'], ['request: other-1', 'at: ' + f.at(), 'mode: apply', '## other replace',
    'target: ' + claim, 'text: ' + rows[2], 'basis: n.md#L3-L3'].join('\n') + '\n').body;
  assert.equal(changed.result, 'saved', JSON.stringify(changed));
  assert.equal(again(1).items[0].status, 'contradiction');
  f.adopt();
  assert.ok(page().includes(rows[2]) && !page().includes(rows[0]), page());
  // The number went to the new wording. In a later task the former wording is a statement of its own, beside it or in its place.
  const later = goal => { f.task = f.run(['build', '--source', 'notes', '--goal-file', '-', '--previous', f.task], goal).task; };
  later('两句都成立');
  assert.equal(again(1).result, 'saved');
  f.adopt();
  assert.ok(page().includes(rows[2]) && page().includes(rows[0]), page());
  later('只留原句');
  const reworded = f.run(['review', f.task, '--section', '/writeReferences']).review.records.map(row => row.value).find(row => row.name === rows[2]).ref;
  assert.equal(back(reworded, 3).result, 'saved');
  assert.match(JSON.stringify(again(1).result), /saved|unchanged/u);
  f.adopt();
  assert.ok(!page().includes(rows[2]) && page().split('text: ' + rows[0]).length === 2, page());
});

test('choosing a use does not make each round read one object further', () => {
  const rows = ['领物交接由值守台办理。', '交接办理时先做存柜检查。', '存柜检查发现箱号不符时退回。', '存柜检查前先做温湿度校准。', '温湿度校准超出范围时停用柜体。'];
  const f = open({ 'counter.md': rows.join('\n') + '\n' }, '说明领物交接的规则');
  const part = (line, other) => '## 要求' + line + '\n' + rows[line - 1] + '\n依据 counter.md#L' + line + '-L' + line + '\n' + (other ? '用到 ' + other + '\n' : '') + '\n';
  for (const [name, type, text] of [['温湿度校准', 'Capability', part(5)], ['存柜检查', 'Capability', part(3) + part(4, '温湿度校准')], ['领物交接', 'Scenario', part(1) + part(2, '存柜检查')]]) {
    assert.equal(f.write({ type, name, kind: 'document' }, text).body.result, 'saved');
  }
  f.adopt();
  const ask = reader(f);
  sealed(f);
  let scope = [];
  for (let round = 0; round < 2; round++) {
    const got = ask({ v: 'kb.consume/2', op: 'prepare', goal: '新增领物交接办理入口', scope, changes: [] });
    const told = got.findings.flatMap(row => row.rule ? [row.rule.text] : []);
    assert.ok(told.includes(rows[2]) && !told.includes(rows[4]), round + JSON.stringify(told));
    scope = got.registration.scope;
    assert.ok(scope[0].uses.length, JSON.stringify(scope));
  }
  assert.ok(ask({ v: 'kb.consume/2', op: 'prepare', goal: '调整存柜检查', scope: [], changes: [] }).findings.some(row => row.rule?.text === rows[4]), 'asked about itself, it brings what it uses');
});

const loan = `# 外借办理
普通外借先做馆藏状态核验，状态为在馆的才能借出。
馆藏状态核验发现馆藏标为修补中时不得借出，改为登记预约。
旧纸票规定自2024年起停用，仅用来核对2024年以前的借阅。
旧纸票规定要求每张纸票盖章后才能续借。
自修室由楼层值守另行管理，与普通外借互不影响。
自修室离座超过三十分钟的，值守可以收回座位。
读者要求跨馆寄还时，普通外借须取得接收馆确认。
接收馆确认超过两日未回复的，不得寄出。
`;

test('what is only mentioned beside an object can be told apart from what it uses, before and after it is adopted', () => {
  const f = open({ 'loan.md': loan }, '说明普通外借怎样办理');
  const say = (head, ...parts) => f.write({ kind: 'document', ...head }, parts.map(([title, line, text, way = '']) => '## ' + title + '\n' + text + '\n依据 loan.md#L' + line + '\n' + way).join('\n')).body;
  const form = body => f.call(['write', f.task, '--request-file', '-'], 'request: r' + Math.random() + '\nat: ' + f.at() + '\nmode: apply\n' + body).body;
  const said = loan.split('\n');
  for (const [name, ...lines] of [['馆藏状态核验', 3], ['旧纸票规定', 4, 5], ['自修室', 6, 7], ['接收馆确认', 9]]) {
    assert.equal(say({ type: 'Capability', name }, ...lines.map(line => ['第' + line + '条', line, said[line - 1]])).result, 'saved');
  }
  const wrote = say({ type: 'Scenario', name: '普通外借' }, ['核验', 2, said[1], '用到 馆藏状态核验\n'], ['旧规定', 4, '办理普通外借不再适用旧纸票规定。', '用到 旧纸票规定\n'],
    ['自修室', 6, said[5], '用到 自修室\n'], ['跨馆寄还', 8, said[7], '用到 接收馆确认\n']);
  // Every relation says what it hands over, and none of them is judged.
  const links = wrote.items.filter(row => row.id.startsWith('use-'));
  assert.deepEqual(links.map(row => row.status), Array(4).fill('saved'));
  for (const [index, words] of ['修补中时不得借出', '旧纸票规定', '离座超过三十分钟', '两日未回复的，不得寄出'].entries()) {
    assert.match(links[index].reason, new RegExp('只问“普通外借”的读者会一并得到.*' + words, 'u'));
  }
  f.adopt();
  const ask = reader(f);
  /** What someone who only named the entry is handed, and whether the old rule can still be looked up by those who ask for it. */
  const handed = () => {
    sealed(f);
    const prepare = (goal, changes) => ask({ v: 'kb.consume/2', op: 'prepare', goal, scope: [], changes });
    const { snapshot } = ask({ providerV: 2, op: 'open', purpose: 'lookup' });
    const [{ id }] = ask({ providerV: 2, op: 'resolve', snapshot, names: ['普通外借'] }).items;
    const entered = JSON.stringify(prepare('增加自助办理', [{ kind: '入口', item: id, from: '柜台', to: '自助', joins: [] }])), old = JSON.stringify(prepare('旧纸票规定', []));
    return [...['修补中时不得借出', '盖章后才能续借', '离座超过三十分钟', '两日未回复'].map(words => entered.includes(words)), old.includes('盖章后才能续借')];
  };
  assert.deepEqual(handed(), [true, true, true, true, true]);

  // Adopted relations are corrected one at a time. The words on both sides stay as they are.
  const wrong = name => {
    f.task = f.run(['build', '--source', 'notes', '--previous', f.task, '--goal-file', '-'], '核对普通外借用到什么').task;
    const formal = f.run(['review', f.task, '--section', '/writeReferences', '--page-size', '200']).review.records.map(row => row.value);
    return formal.find(row => row.kind === 'link' && row.name.includes(name))?.ref ?? assert.fail(JSON.stringify(formal));
  };
  assert.equal(form('## a replace\ntarget: ' + wrong('旧纸票规定') + '\nrelation: references\nbasis: loan.md#L4\nreason: 只作对照\n').result, 'saved');
  f.adopt();
  assert.deepEqual(handed(), [true, false, true, true, true], 'one correction changes one relation');
  assert.equal(form('## a withdraw\ntarget: ' + wrong('自修室') + '\nbasis: loan.md#L6\nreason: 只为划清边界\n').result, 'saved');
  f.adopt();
  assert.deepEqual(handed(), [true, false, false, true, true]);
  assert.equal(uses(f), 2);
});

test('a relation still in the draft can be told as a mention, or changed into one', () => {
  const f = open({ 'loan.md': loan }, '说明普通外借怎样办理');
  const say = (head, body) => f.write({ kind: 'document', ...head }, body).body;
  assert.equal(say({ type: 'Capability', name: '自修室' }, '## 离座\n自修室离座超过三十分钟的，值守可以收回座位。\n依据 loan.md#L7\n').result, 'saved');
  const boundary = '## 边界\n自修室另行管理，与普通外借互不影响。\n依据 loan.md#L6\n';
  const wrote = say({ type: 'Scenario', name: '普通外借' }, boundary + '用到 自修室\n').items.at(-1);
  const beside = say({ target: '普通外借' }, '## 边界\n依据 loan.md#L6\n参照 自修室\n').items[0];
  assert.deepEqual([beside.status, beside.reason.includes('还有一条使用关系 ' + wrote.ref)], ['saved', true], 'the wrong one is still in force, and named: ' + beside.reason);
  const change = (id, body) => f.call(['write', f.task, '--request-file', '-'], 'request: ' + id + '\nat: ' + f.at() + '\nmode: apply\n## a ' + body + '\nbasis: loan.md#L6\nreason: 只为划清边界\n').body.items[0];
  assert.equal(change('one', 'withdraw\ntarget: ' + beside.ref).status, 'saved');
  const changed = change('two', 'replace\ntarget: ' + wrote.ref + '\nrelation: references');
  assert.deepEqual([changed.status, changed.after, changed.reason], ['saved', '普通外借 references 自修室', undefined]);
  assert.equal(prepared(f).unwritten?.unlinked, undefined, 'the author has said what it is');
  // Before the basis it is text.
  assert.match(say({ target: '自修室' }, '## 说明\n参照 普通外借\n依据 loan.md#L6\n').items[0].ref, /^claim-/u);
  f.adopt();
  assert.deepEqual([f.git('grep', '-h', 'rel:', 'HEAD', '--', 'kb').trim()], ['rel: references']);
});
