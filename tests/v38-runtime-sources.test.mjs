import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';

const stage = mkdtempSync(join(tmpdir(), 'kb-v38-runtime-'));
after(() => rmSync(stage, { recursive: true, force: true }));
let archive;
function fixture(name) {
  const f = createTrial(join(stage, name), archive ??= packageWorkspace(stage));
  return { ...f, kit: name => import(pathToFileURL(join(f.w, 'kit', name + '.mjs')).href) };
}

async function records(f) {
  const { renderRecord } = await f.kit('knowledge/format');
  const { storedEvidence } = await f.kit('knowledge/merge');
  const { evidence } = await f.kit('knowledge/reconstruction/evidence');
  const { digest } = await f.kit('shared/values');
  mkdirSync(join(f.k, 'kb'));
  const write = row => writeFileSync(join(f.k, 'kb', row.id + '.md'), renderRecord(row));
  const proof = (name, path, content, text, version = digest(content)) => {
    const row = storedEvidence(evidence('synthetic-old-task', name, path, '2-2', version, text));
    write(row);
    return row;
  };
  const save = () => { f.git('add', '--', 'kb'); f.git('commit', '-qm', 'Formal synthetic records'); };
  return { proof, write, save };
}

function details(run, task, at) {
  const rows = [];
  let cursor;
  do {
    const { review } = run(['try-read', task, '--check', '--section', '/items', '--page-size', '15', '--request-file', '-',
      ...(cursor ? ['--cursor', cursor] : [])], { at });
    rows.push(...review.records.map(record => record.value));
    cursor = review.nextCursor;
  } while (cursor);
  return rows;
}

test('the first normal build can name absent old version tokens without asserting their level', async () => {
  const f = fixture('new-workspace');
  const { assemble } = await f.kit('api/workspace');
  const { proof, write, save } = await records(f);
  const source = 'guide';
  const name = '池岸维护';
  const a = '短停窗口应在开阀以后登记。';
  const b = '缺少备注时仍保留台账。';
  const aRecord = '旧交接\n' + a + '\n';
  const bRecord = '旧登记\n' + b + '\n';
  const stale = proof(source, 'transfer.opaque', aRecord, a);
  const same = proof(source, 'earlier-name.opaque', bRecord, b);
  const annotation = '外部\n到件另行记录。\n';
  const external = proof(source, 'annotation.opaque', annotation, '到件另行记录。', 'a'.repeat(64));
  const opaque = proof(source, 'schedule.opaque', '外部\n班次另查。\n', '班次另查。', 'provider/23');
  write({ id: 'cap.bank', type: 'Capability', name, evidence: [],
    fields: [
      { id: 'window', name: '交接时间', value: '开阀后', kind: 'observation', scope: '交接', text: a, evidence: [stale.id] },
      { id: 'retention', name: '保存台账', value: '作为记录', kind: 'observation', scope: '记录', text: b, evidence: [same.id] },
      { id: 'annotation', name: '到件登记', value: '单独处理', kind: 'observation', scope: '记录', text: '到件另行记录。', evidence: [external.id] },
      { id: 'schedule', name: '班次登记', value: '另查', kind: 'observation', scope: '记录', text: '班次另查。', evidence: [opaque.id] },
    ] });
  save();
  writeFileSync(join(f.publicRoot, 'transfer.opaque'), '新交接\n已到停机时段先关闭开阀申请。\n' + a + '\n');
  writeFileSync(join(f.publicRoot, 'current-copy.opaque'), bRecord);
  writeFileSync(join(f.publicRoot, 'annotation.opaque'), annotation);
  const api = assemble(f.w, { version: 'v38-runtime-first' });
  const run = (args, input = '') => api(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
    sources: [{ id: source, kind: 'directory', root: f.publicRoot }],
  });
  const built = run(['build', '--source', source, '--goal-file', '-'], '说明' + name);
  const initial = built.useCheck;
  assert.equal(initial?.subject, 'baseline');
  const available = details(run, built.task, initial.at);
  const actual = available.find(row => row.after?.route === 'natural');
  assert.ok(actual?.after.fragments.some(row => row.text === a));
  assert.ok(actual?.after.fragments.some(row => row.text === b));
  assert.ok(available.every(row => row.after?.versionStatus !== 'no_current_match'), 'legacy tokens do not prove member-level provenance');
  const signals = available.filter(row => row.kind === 'source' && row.after?.versionStatus === 'unverified_scope');
  assert.equal(signals.length, 2, JSON.stringify(available).slice(0, 3200));
  const old = signals.find(row => row.refs.some(ref => ref.endsWith('/' + stale.id)));
  assert.equal(old?.before.text, a);
  assert.ok(old.before.ref.endsWith('/cap.bank/fields/window'));
  assert.ok(!JSON.stringify(signals).includes(same.id));
  assert.ok(actual.refs.some(ref => ref.endsWith('/' + external.id)));
  assert.ok(signals.some(row => row.before.text === '到件另行记录。' && row.refs.some(ref => ref.endsWith('/' + external.id))));
  assert.ok(!JSON.stringify(signals).includes(opaque.id));
  assert.ok(signals.every(row => !row.position), 'content-version lookup must not guess the old path');
  assert.ok(initial.next.some(row => row.kind === 'agent' && row.items.includes(old.id)));
  assert.equal(initial.counts.compared, 0);

  const scoped = assemble(f.w, { version: 'v38-runtime-first',
    source: () => ({ version: 'selected-range', paths: ['transfer.opaque'] }) });
  const runScoped = (args, input = '') => scoped(args, typeof input === 'string' ? input : JSON.stringify(input));
  const restricted = runScoped(['build', '--source', source, '--goal-file', '-'], '说明' + name);
  const limited = details(runScoped, restricted.task, restricted.useCheck.at);
  assert.ok(limited.some(row => row.after?.route === 'natural' && row.after.fragments?.some(fragment => fragment.text === a)));
  assert.ok(limited.every(row => !['no_current_match', 'unverified_scope'].includes(row.after?.versionStatus)));
});

test('an explicit predecessor rechecks fixed originals across batches without reusing a historical write handle', async () => {
  const f = fixture('predecessor');
  const { assemble } = await f.kit('api/workspace');
  const { proof, write, save } = await records(f);
  const source = 'notes';
  const name = '展柜交接';
  const cases = ['same', 'same-fragment', 'different-fragment', 'unavailable', 'only-wide',
    ...Array.from({ length: 6 }, (_, index) => 'additional-' + index)].map((key, index) => ({ key,
    path: key + '.opaque', text: '按登记册核对第 ' + (index + 1) + ' 项标记。' }));
  const content = (text, footer = '交接人员另记日期。') => '交接记录\n' + text + '\n' + footer + '\n';
  for (const row of cases) writeFileSync(join(f.publicRoot, row.path), content(row.text));
  const api = assemble(f.w, { version: 'v38-runtime-predecessor' });
  const run = (args, input = '') => api(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
    sources: [{ id: source, kind: 'directory', root: f.publicRoot }],
  });
  const build = extra => run(['build', '--source', source, ...extra, '--goal-file', '-'], '说明' + name);
  const older = build([]);
  const fields = cases.map(row => {
    const result = run(['read', older.task, '--item', older.next.item, '--source', source, '--path', row.path, '--lines',
      row.key === 'only-wide' ? '1-3' : '2-2']);
    assert.ok(result.evidence);
    row.oldHandle = result.evidence;
    row.formal = proof(source, row.path, content(row.text), row.text);
    return { id: row.key, name: row.key, value: '按登记', kind: 'observation', scope: '交接', text: row.text,
      evidence: [row.formal.id] };
  });
  write({ id: 'cap.case-register', type: 'Capability', name, evidence: [], fields });
  save();
  const byKey = key => cases.find(row => row.key === key);
  writeFileSync(join(f.publicRoot, byKey('same-fragment').path), content(byKey('same-fragment').text, '同时登记修改人。'));
  const amended = '先核对锁定状态，再查登记。';
  writeFileSync(join(f.publicRoot, byKey('different-fragment').path), content(amended));
  writeFileSync(join(f.publicRoot, byKey('unavailable').path), '此处只保留标题。\n');
  const next = build(['--previous', older.task]);
  let summary = next.useCheck;
  assert.ok(summary?.nextCursor, JSON.stringify(summary).slice(0, 3200));
  const first = summary;
  const cursor = new Set();
  while (summary.nextCursor) {
    assert.ok(!cursor.has(summary.nextCursor));
    cursor.add(summary.nextCursor);
    summary = run(['try-read', next.task, '--check']).useCheck;
    assert.equal(summary.at, first.at);
  }
  const captured = details(run, next.task, first.at);
  const unmatched = captured.filter(row => row.after?.versionStatus === 'no_current_match');
  assert.ok(unmatched.some(row => row.refs.some(ref => ref.endsWith('/' + byKey('same-fragment').formal.id))));
  assert.ok(!unmatched.some(row => row.refs.some(ref => ref.endsWith('/' + byKey('same').formal.id))));
  const position = key => captured.find(row => row.kind === 'source' && row.after?.predecessorEvidence === byKey(key).formal.id);
  assert.equal(position('same')?.after.versionStatus, 'verified_original');
  assert.equal(position('same').position.lines, '2-2');
  const sameFragment = position('same-fragment');
  assert.equal(sameFragment?.after.versionStatus, 'changed_same_fragment');
  assert.equal(sameFragment.after.original, byKey('same-fragment').text);
  assert.notEqual(sameFragment.after.oldVersion, sameFragment.position.version);
  assert.equal(position('different-fragment')?.after.versionStatus, 'changed_fragment');
  assert.equal(position('different-fragment').after.original, amended);
  assert.equal(position('unavailable')?.after.versionStatus, 'old_position_unavailable');
  assert.equal(position('unavailable').position, undefined);
  assert.equal(position('only-wide'), undefined);
  assert.ok(cases.filter(row => row.key.startsWith('additional-')).every(row => position(row.key)?.after.versionStatus === 'verified_original'));
  assert.equal(summary.counts.compared, 0);
  assert.throws(() => run(['read', next.task, '--item', next.next.item, '--evidence', byKey('same').oldHandle]),
    { result: 'invalid_arguments' });
  assert.deepEqual(run(['try-read', next.task, '--check']).useCheck, summary);
});

test('withdrawing predecessor investigation hides the old positional checks from replay and detail', async () => {
  const f = fixture('withdrawn-predecessor');
  const { assembleManagedWorkspace } = await f.kit('api/managed-workspace');
  const { proof, write, save } = await records(f);
  const source = 'current';
  const path = 'desk.opaque';
  const text = '关柜时从另一个栏位核数。';
  const body = '值班说明\n' + text + '\n';
  writeFileSync(join(f.publicRoot, path), body);
  let oldTask;
  let withdrawn = false;
  let currentReadDenied = false;
  const raw = () => ({ status: 'raw', reason: 'inactive' });
  const api = assembleManagedWorkspace(f.w, { version: 'v38-predecessor-withdrawal' }, { select: raw, recheck: raw }, {
    conventionWorkspaceV: 1, grant: (pin, kind) => kind === 'investigate' &&
      (pin.task === oldTask ? withdrawn : currentReadDenied) ? undefined : { actor: 'author', scope: 'authorized-desk' },
  });
  const run = (args, input = '') => api.run(args, typeof input === 'string' ? input : JSON.stringify(input));
  await run(['init', '--config-file', '-', '--apply'], { format: 1,
    knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
    sources: [{ id: source, kind: 'directory', root: f.publicRoot }] });
  const build = (...extra) => run(['build', '--source', source, ...extra, '--goal-file', '-'], '说明值班交接');
  const before = await build();
  oldTask = before.task;
  assert.ok((await run(['read', oldTask, '--item', before.next.item, '--source', source, '--path', path, '--lines', '2-2'])).evidence);
  const old = proof(source, path, body, text);
  write({ id: 'cap.desk', type: 'Capability', name: '值班交接', evidence: [],
    fields: [{ id: 'end', name: '关柜核对', value: '栏位', text, kind: 'observation', scope: '交接', evidence: [old.id] }] });
  save();
  writeFileSync(join(f.publicRoot, path), body + '交接后另存登记。\n');
  const current = await build('--previous', oldTask);
  const check = ['try-read', current.task, '--check'];
  const page = at => run([...check, '--section', '/items', '--page-size', '20', '--request-file', '-'], { at });
  const at = current.useCheck.at;
  const visible = (await page(at)).review.records.map(record => record.value);
  assert.ok(visible.some(value => value.after?.predecessorEvidence === old.id));
  assert.ok(visible.some(value => value.after?.versionStatus === 'no_current_match'));
  const request = { at, requestId: 'granted' };
  assert.equal((await run([...check, '--request-file', '-'], request)).useCheck.at, at);
  withdrawn = true;
  await assert.rejects(page(at), { result: 'out_of_scope' });
  await assert.rejects(run([...check, '--request-file', '-'], request), { result: 'out_of_scope' });
  const refreshed = (await run(check)).useCheck;
  assert.notEqual(refreshed.at, at);
  const limited = (await page(refreshed.at)).review.records.map(record => record.value);
  assert.ok(limited.every(value => !value.after?.predecessorEvidence && value.after?.versionStatus !== 'no_current_match'));
  assert.ok(limited.some(value => value.after?.versionStatus === 'unverified_scope'));
  currentReadDenied = true;
  const withoutOriginal = (await run(check)).useCheck;
  assert.ok((await page(withoutOriginal.at)).review.records.every(({ value }) =>
    !['no_current_match', 'unverified_scope'].includes(value.after?.versionStatus)));
});
