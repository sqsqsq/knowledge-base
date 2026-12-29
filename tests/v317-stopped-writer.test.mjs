import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-317-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(join(base, 'built')), cwd = join(base, '调用 目录'), notes = join(base, '资料'), added = join(base, '新增');
for (const path of [cwd, notes, added]) mkdirSync(path);
writeFileSync(join(notes, '规定.md'), '# 借用\n\n自习室由服务台登记，不得代办。\n连续三次未到的，停借十四天。\n');
// Holds a real process at one moment of its write. The package itself is not changed.
const hook = join(base, 'hold.mjs');
writeFileSync(hook, `import { DatabaseSync } from 'node:sqlite'; import fs, { existsSync, writeFileSync } from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
  const { HOLD: at, HOLD_FILE: file } = process.env, exec = DatabaseSync.prototype.exec; let writing;
  const mark = (name, body = '') => writeFileSync(file + name, body);
  const hold = () => { mark('.held', String(process.pid)); const cell = new Int32Array(new SharedArrayBuffer(4)); const end = Date.now() + 60_000; while (!existsSync(file + '.go')) { if (Date.now() > end) process.exit(9); Atomics.wait(cell, 0, 0, 5); } };
  if (at === 'register' && /kb\\.mjs$/.test(process.argv[1] ?? '')) { const open = fs.openSync; fs.openSync = (path, ...rest) => { if (String(path).endsWith('registration.tmp')) hold(); return open(path, ...rest); }; syncBuiltinESMExports(); }
  if (at && /kb\\.mjs$/.test(process.argv[1] ?? '')) DatabaseSync.prototype.exec = function (sql) {
    if (sql === 'BEGIN IMMEDIATE') { writing = this; if (at === 'before') hold(); mark('.asked'); }
    if (sql === 'COMMIT' && writing === this && at === 'inside') hold();
    return exec.call(this, sql);
  };`);

const line = (root, args) => ['/d', '/s', '/c', '"' + [join(root, 'kb.cmd'), ...args, '--json'].map(arg => '"' + arg + '"').join(' ') + '"'];
function invoke(root, args, input, code = 0) {
  const run = spawnSync(process.env.ComSpec, line(root, args), { cwd, input, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 45_000 });
  assert.equal(run.status, code, run.stdout + run.stderr);
  return JSON.parse(run.stdout);
}
let runs = 0;
async function held(root, args, input, at) {
  const file = join(base, 'mark' + ++runs);
  const child = spawn(process.env.ComSpec, line(root, args), { cwd, windowsVerbatimArguments: true,
    env: { ...process.env, NODE_OPTIONS: '--import=' + pathToFileURL(hook).href, HOLD: at, HOLD_FILE: file } });
  let out = '';
  child.stdout.setEncoding('utf8').on('data', text => { out += text; });
  child.stdin.end(input ?? '');
  const done = new Promise(resolve => child.on('close', code => resolve({ code, body: out && JSON.parse(out) })));
  const wait = async name => { for (let left = 4000; !existsSync(file + name); left--) { assert.ok(left && child.exitCode === null, 'never came to ' + name + out); await sleep(5); } };
  if (at !== 'none') await wait('.held');
  return { done, wait, go: () => writeFileSync(file + '.go', ''), pid: () => Number(readFileSync(file + '.held', 'utf8')) };
}
const install = name => { const root = join(base, name); mkdirSync(root); execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', root]); return root; };
function setup(name) {
  const root = install(name);
  const { workspace } = invoke(root, ['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources: [{ id: '资料', kind: 'directory', root: notes }] }));
  const { task, next: { item } } = invoke(root, ['build', '--source', '资料', '--goal-file', '-'], '怎样登记');
  const { evidence } = invoke(root, ['read', task, '--item', item, '--source', '资料', '--path', '规定.md']);
  const { input } = invoke(root, ['resume', task]).next;
  const body = (revision, text) => JSON.stringify({ workspace, task, item, revision, input, decisions: [], unknown: ['请假怎样算'], claims: [
    { subject: '登记', kind: 'document', form: 'object', detail: { type: '动作', name: '登记' }, scope: '自习室', text, evidence: [evidence] }] });
  const submit = ['submit', task, '--item', item, '--file', '-'];
  assert.equal(invoke(root, submit, body(0, '服务台登记')).revision, 1);
  return { root, workspace, task, item, body, submit };
}
const rows = root => {
  const db = new DatabaseSync(join(root, '.kb', 'tasks.sqlite'), { readOnly: true });
  try { return ['tasks', 'observations', 'submissions'].map(name => db.prepare('SELECT count(*) AS n FROM ' + name).get().n); } finally { db.close(); }
};
const more = JSON.stringify({ format: 1, sources: [{ id: '资料', kind: 'directory', root: notes }, { id: '新增资料', kind: 'directory', root: added }] });
const register = ['init', '--config-file', '-', '--apply'];
const move = (from, id) => ['migrate', '--from', from, '--workspace-id', id, '--stopped', '--apply'];

test('a writer that was under way when the workspace moved cannot save into the root it left', async () => {
  const { root, workspace, task, item, body, submit } = setup('原根'), next = install('新根'), before = rows(root);
  const late = await Promise.all([
    held(root, submit, body(1, '迟到的提交'), 'before'),
    held(root, ['read', task, '--item', item, '--source', '资料', '--path', '规定.md', '--lines', '4-4'], undefined, 'before'),
    held(root, ['build', '--source', '资料', '--goal-file', '-'], '迟到的任务', 'before'),
    held(root, register, more, 'register'),
  ]);
  assert.equal(invoke(next, move(root, workspace)).result, 'migrated');
  for (const writer of late) writer.go();
  for (const { done } of late) { const { code, body: reply } = await done; assert.deepEqual([code, reply.result], [4, 'stale_input'], JSON.stringify(reply)); }
  assert.deepEqual(rows(root), before);
  // Nothing was left behind, so the way back is still open. It holds for the root that is left this time as well.
  const other = await held(next, ['build', '--source', '资料', '--goal-file', '-'], '又一个迟到的任务', 'before');
  assert.equal(invoke(root, [...move(next, workspace), '--rollback']).result, 'restored');
  other.go();
  assert.equal((await other.done).body.result, 'stale_input');
  assert.deepEqual(rows(next), before);
  assert.equal(invoke(root, submit, body(1, '回退后继续')).revision, 2);
});

test('a move does not go past a save that has not ended', async () => {
  const { root, workspace, task, item, body, submit } = setup('未停写'), next = install('接收'), writer = await held(root, submit, body(1, '先到的提交'), 'inside');
  assert.equal(invoke(next, move(root, workspace), undefined, 4).result, 'stale_input');
  assert.ok(!existsSync(join(next, '.kb')) && !existsSync(join(root, '.kb', 'migrated.json')));
  writer.go();
  assert.equal((await writer.done).body.revision, 2);
  assert.equal(invoke(next, move(root, workspace)).result, 'migrated');
  assert.equal(invoke(next, ['read', task, '--result', item, '--revision', '2']).content.claims[0].text, '先到的提交');
});

test('a save that ends while the move is being checked is not left behind', async () => {
  const { root, workspace, task, item, body, submit } = setup('核对期间'), next = install('核对目标'), moving = await held(next, move(root, workspace), undefined, 'before');
  assert.equal(invoke(root, submit, body(1, '核对之后的提交')).revision, 2);
  moving.go();
  const { code, body: reply } = await moving.done;
  assert.deepEqual([code, reply.result], [4, 'stale_input'], JSON.stringify(reply));
  assert.ok(!existsSync(join(next, '.kb')) && !existsSync(join(root, '.kb', 'migrated.json')));
  assert.equal(invoke(next, move(root, workspace)).result, 'migrated');
  assert.equal(invoke(next, ['read', task, '--result', item, '--revision', '2']).content.claims[0].text, '核对之后的提交');
});

test('a source or a patch that is added while the move is being checked is not left behind', async () => {
  const { root, workspace } = setup('登记期间'), next = install('登记目标'), patch = 'x', name = createHash('sha256').update(patch).digest('hex') + '.patch';
  const adding = [() => invoke(root, register, more), () => { mkdirSync(join(root, '.kb', 'changes')); writeFileSync(join(root, '.kb', 'changes', name), patch); }];
  for (const add of adding) {
    const moving = await held(next, move(root, workspace), undefined, 'before');
    add();
    moving.go();
    const { code, body: reply } = await moving.done;
    assert.deepEqual([code, reply.result], [4, 'stale_input'], JSON.stringify(reply));
    assert.ok(!existsSync(join(next, '.kb')) && !existsSync(join(root, '.kb', 'migrated.json')));
  }
  assert.equal(invoke(next, move(root, workspace)).result, 'migrated');
  assert.ok(existsSync(join(next, '.kb', 'changes', name)) && readFileSync(join(next, 'kb.workspace.json'), 'utf8').includes('新增资料'));
});

test('each store looks for the stop mark again before it saves', async () => {
  const { root, workspace, task } = setup('各处存储'), mark = join(root, '.kb', 'migrated.json'), stopped = { result: 'stale_input' };
  const load = path => import(pathToFileURL(join(root, 'kit', 'adapters', path + '.mjs')).href);
  const [{ ledger }, { trialStore }, { createTask }] = await Promise.all(['publication/ledger', 'workspace/try-read-store', 'workspace/tasks'].map(load));
  const stop = () => writeFileSync(mark, '{}');
  assert.throws(() => trialStore(root).transaction(workspace, task, stop), stopped);
  rmSync(mark);
  assert.throws(() => ledger(root).update('目标', stop), stopped);
  const fresh = join(base, '还没有任务');
  mkdirSync(join(fresh, '.kb'), { recursive: true });
  writeFileSync(join(fresh, '.kb', 'migrated.json'), '{}');
  assert.throws(() => createTask(fresh, { workspace, task }), stopped);
  assert.deepEqual(readdirSync(join(fresh, '.kb')), ['migrated.json']);
});

test('a database that somebody holds is not moved', () => {
  const { root, workspace } = setup('占用'), next = install('占用目标'), db = new DatabaseSync(join(root, '.kb', 'tasks.sqlite'));
  db.exec('BEGIN IMMEDIATE');
  assert.match(invoke(next, move(root, workspace), undefined, 4).gaps.join(), /未结束/u);
  db.close();
  assert.equal(invoke(next, move(root, workspace)).result, 'migrated');
  // A first build that was cut off leaves an empty file. It has nothing to keep and is no reason to stay.
  const empty = install('空库'), other = install('空库目标');
  const { workspace: id } = invoke(empty, register, more);
  writeFileSync(join(empty, '.kb', 'tasks.sqlite'), '');
  assert.equal(invoke(other, move(empty, id)).result, 'migrated');
  assert.equal(invoke(empty, [...move(other, id), '--rollback']).result, 'restored');
});

test('one of two competing writers dies inside of its save and the other goes on', async () => {
  const { root, task, item, body, submit } = setup('竞争'), first = await held(root, submit, body(1, '甲'), 'inside'), second = await held(root, submit, body(1, '乙'), 'none');
  await second.wait('.asked');
  process.kill(first.pid());
  await first.done;
  assert.deepEqual([(await second.done).body.revision, invoke(root, submit, body(1, '甲'), 4).result], [2, 'revision_conflict']);
  assert.deepEqual([1, 2].map(revision => invoke(root, ['read', task, '--result', item, '--revision', String(revision)]).content.claims[0].text), ['服务台登记', '乙']);
});

test('text that a console turned into question marks is not kept', () => {
  const { root, body, submit } = setup('问号'), before = rows(root), lost = text => text.replace(/[^\x00-\x7f]/gu, '?');
  for (const [args, input] of [[['build', '--source', '资料', '--goal-file', '-'], '登记'], [['build', '--source', '资料', '--goal-file', '-'], '怎样登记自习室\r\n'], [submit, body(1, '不得代办')], [submit, body(1, '超过三次 > 停借').replace('>', '\\u003e')]]) {
    // The name of the source stays readable here, so only the text itself can give it away.
    const reply = invoke(root, args, lost(input), 2);
    assert.match(reply.gaps.join(), /问号/u);
  }
  assert.deepEqual(rows(root), before);
  for (const goal of ['why?', 'a ?? b', '怎样算 ???', '\\u767b\\u8bb0???']) assert.equal(invoke(root, ['build', '--source', '资料', '--goal-file', '-'], goal).result, 'waiting_for_analysis');
});
