import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync,
  unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-21-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(base);
const cwd = join(base, '调用 目录');
const notes = join(base, '普通 资料');
const repo = join(base, '来源 仓');
const target = join(base, '知识 仓');
const goal = '设备归还时由谁签收？';
const text = '领取登记\n归还时由值班人签收\n确认入柜\n';
const file = join(notes, '流程.txt');
const gitFile = join(repo, '交接.txt');
for (const root of [cwd, notes, repo, target, join(base, 'hooks')]) mkdirSync(root);
writeFileSync(file, text);
writeFileSync(join(cwd, '目标.txt'), goal);
writeFileSync(gitFile, '原始交接');

function git(root, ...args) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
  env.GIT_CONFIG_GLOBAL = 'NUL';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return execFileSync('git.exe', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + join(base, 'hooks'), ...args,
  ], { cwd: root, env, encoding: 'utf8' }).trim();
}

for (const root of [repo, target]) git(root, 'init', '-q', '-b', 'main', '--template=' + join(base, 'hooks'));
git(repo, 'add', '--', '交接.txt');
git(repo, 'commit', '-qm', 'initial');
const fixed = git(repo, 'rev-parse', 'HEAD');

function command(root, args) {
  const tokens = [join(root, 'kb.cmd'), ...args, '--json'];
  const line = tokens.map(token => '"' + token + '"').join(' ');
  return ['/d', '/s', '/c', '"' + line + '"'];
}

function invoke(root, args, code = 0, input) {
  const run = spawnSync(process.env.ComSpec, command(root, args), {
    cwd, input, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(run.error);
  assert.equal(run.status, code, run.stdout + run.stderr);
  const response = JSON.parse(run.stdout);
  assert.ok(Array.isArray(response.gaps));
  return response;
}

const config = {
  format: 1, sources: [
    { id: '手册', kind: 'directory', root: '../普通 资料' },
    { id: '仓库', kind: 'git', root: '../来源 仓' },
  ],
  knowledge: { id: '基线', root: '../知识 仓', ref: 'refs/heads/main' },
};

function workspace(name) {
  const root = join(base, name);
  mkdirSync(root);
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', root]);
  invoke(root, ['init', '--config-file', '-', '--apply'], 0, JSON.stringify(config));
  return root;
}

function build(root) {
  const response = invoke(root, ['build', '--source', '手册', '--source', '仓库', '--goal-file', '目标.txt']);
  assert.equal(response.result, 'waiting_for_analysis');
  assert.equal(response.goal, goal);
  assert.equal(response.knowledge.status, 'empty');
  assert.equal(response.sources.find(s => s.id === '仓库').commit, fixed);
  assert.equal(response.next.revision, 0);
  return response;
}

function read(root, task, source = '手册', path = '流程.txt', lines = []) {
  return invoke(root, ['read', task.task, '--item', task.next.item, '--source', source, '--path', path, ...lines]);
}

function candidate(task, observed) {
  const evidence = [observed.evidence];
  return {
    workspace: task.workspace, task: task.task, item: task.next.item, revision: observed.revision,
    input: observed.input,
    claims: [
      { subject: '签收', kind: 'document', form: 'object', detail: { type: '动作', name: '归还签收' },
        scope: '归还', text: '需要签收', evidence },
      { subject: '人员', kind: 'document', form: 'object', detail: { type: '角色', name: '值班人' },
        scope: '归还', text: '值班人执行', evidence },
      { subject: '签收', kind: 'document', form: 'link', detail: { rel: '经办', to: '人员' },
        scope: '归还', text: '签收由值班人办理', evidence },
    ],
    decisions: [
      { topic: '代签', scope: '夜班', status: '待决定', reason: '缺少值班表', basis: evidence, owner: '主管' },
      { topic: '自助', scope: '当前流程', status: '排除', reason: '手册限定签收', basis: evidence },
    ],
    unknown: ['临时值班能否代签'],
  };
}

function submitArgs(body, fileName = '-') {
  return ['submit', body.task, '--item', body.item, '--file', fileName];
}

function submit(root, body, code = 0) {
  return invoke(root, submitArgs(body), code, JSON.stringify(body));
}

function result(root, body, revision = 1, code = 0) {
  return invoke(root, ['read', body.task, '--result', body.item, '--revision', String(revision)], code);
}

test('a new process can resume an original result and replay an exact submission', () => {
  const root = workspace('调查 甲');
  assert.deepEqual(invoke(root, ['status']).tasks, []);
  invoke(root, ['resume', 'unknown'], 2);
  invoke(root, ['build', '--goal-file', '目标.txt'], 2);
  invoke(root, ['build', '--source', '未登记', '--goal-file', '目标.txt'], 2);
  assert.deepEqual(readdirSync(join(root, '.kb')), []);
  const task = build(root);
  const repeated = invoke(root, ['init', '--config-file', '-', '--apply'], 0, JSON.stringify(config));
  assert.equal(repeated.result, 'unchanged');
  assert.ok(!('tasks' in repeated));
  assert.equal(invoke(root, ['resume', task.task]).next.question, goal);
  const observed = read(root, task, '手册', '流程.txt', ['--lines', '2-2']);
  assert.equal(observed.content, '归还时由值班人签收');
  assert.ok(observed.evidence);
  assert.equal(invoke(root, ['read', task.task, '--item', task.next.item, '--evidence', observed.evidence]).content, observed.content);
  const body = candidate(task, observed);
  const raw = JSON.stringify(body, null, 2);
  writeFileSync(join(cwd, '候选.json'), raw);
  const accepted = invoke(root, submitArgs(body, '候选.json'));
  assert.equal(accepted.result, 'accepted');
  assert.equal(accepted.revision, 1);
  assert.ok(accepted.gaps.includes(body.unknown[0]));
  const restored = invoke(root, ['resume', task.task]);
  assert.equal(restored.previous[0].revision, 1);
  assert.deepEqual(restored.candidate, body);
  assert.equal(restored.next.revision, 1);
  assert.equal(invoke(root, ['status']).tasks[0].task, task.task);
  const saved = result(root, body);
  assert.deepEqual(saved.content, body);
  assert.equal(saved.raw, raw);
  const replay = submit(root, { ...body, claims: body.claims.map(({ text, ...rest }) => ({ text, ...rest })) });
  assert.equal(replay.revision, 1);
  assert.equal(replay.result, 'accepted');
  assert.equal(invoke(root, ['resume', task.task]).previous.length, 1);
  const second = { ...body, revision: 1, unknown: ['仍缺授权'] };
  assert.equal(submit(root, second).revision, 2);
  assert.equal(submit(root, body).revision, 1);
  const database = join(root, '.kb', 'tasks.sqlite');
  const before = readFileSync(database);
  assert.deepEqual(result(root, body).content, body);
  assert.deepEqual(result(root, body, 2).content, second);
  result(root, body, 3, 2);
  assert.deepEqual(readFileSync(database), before);
  const another = invoke(root, ['build', '--source', '手册', '--source', '手册', '--goal-file', '-'], 0, '其他调查');
  assert.equal(another.sources.length, 1);
  assert.equal(another.goal, '其他调查');
  assert.equal(invoke(root, ['status']).tasks.length, 2);
  assert.equal(invoke(root, ['resume', task.task]).next.revision, 2);
  invoke(root, ['read', another.task, '--item', another.next.item, '--source', '仓库', '--path', '交接.txt'], 3);
});

test('the task rejects forged references, approval, wrong versions and cross-workspace data', t => {
  const root = workspace('边界 甲');
  const other = workspace('边界 乙');
  const task = build(root);
  const foreign = build(other);
  const observed = read(root, task);
  const alien = read(other, foreign);
  assert.notEqual(observed.evidence, alien.evidence);
  const body = candidate(task, observed);
  invoke(other, submitArgs(body), 2, JSON.stringify(body));
  submit(root, { ...body, workspace: foreign.workspace }, 3);
  submit(root, { ...body, input: 'wrong' }, 4);
  submit(root, { ...body, revision: 8 }, 4);
  submit(root, { ...body, decisions: [{ ...body.decisions[0], status: '已批准' }] }, 2);
  submit(root, { ...body, claims: [{ ...body.claims[0], evidence: [alien.evidence] }] }, 2);
  submit(root, { ...body, claims: [{ ...body.claims[2], detail: { rel: '经办', to: '未知对象' } }] }, 2);
  invoke(root, submitArgs(body), 2, JSON.stringify(body).slice(0, -2));
  invoke(root, ['read', task.task, '--item', body.item, '--evidence', alien.evidence], 2);
  invoke(root, ['read', task.task, '--item', body.item, '--source', '手册', '--path', '../目标.txt'], 3);
  const alias = join(notes, '越界');
  symlinkSync(cwd, alias, 'junction');
  t.after(() => unlinkSync(alias));
  invoke(root, ['read', task.task, '--item', body.item, '--source', '手册', '--path', '越界/目标.txt'], 3);
  const miss = read(root, task, '手册', '没有.txt');
  assert.equal(miss.result, 'not_found');
  assert.equal(miss.evidence, undefined);
  assert.notEqual(miss.input, observed.input);
  submit(root, body, 4);
  const pending = invoke(root, ['resume', task.task]);
  assert.deepEqual(pending.previous, []);
  assert.equal(pending.next.revision, 0);
  assert.equal(pending.observations.length, 2);
  assert.equal(submit(root, { ...body, input: miss.input }).revision, 1);
  const added = join(notes, '没有.txt');
  writeFileSync(added, '新增内容');
  t.after(() => unlinkSync(added));
  assert.equal(invoke(root, ['resume', task.task]).result, 'paused');
  submit(root, { ...body, input: miss.input, revision: 1 }, 4);
});

test('a changed file pauses the original input and removing authority denies historical output', () => {
  const root = workspace('变更');
  const task = build(root);
  const observed = read(root, task);
  const body = candidate(task, observed);
  submit(root, body);
  writeFileSync(file, '新版本');
  try {
    invoke(root, ['read', task.task, '--item', body.item, '--source', '手册', '--path', '流程.txt'], 4);
    const replay = submit(root, body);
    assert.equal(replay.revision, 1);
    assert.equal(replay.replay, true);
    assert.equal(replay.next, null);
    assert.match(replay.gaps.join(' '), /普通文件版本已变化/);
    submit(root, { ...body, revision: 1 }, 4);
    const paused = invoke(root, ['resume', task.task]);
    assert.equal(paused.result, 'paused');
    assert.equal(paused.next, null);
    assert.equal(paused.previous.length, 1);
    assert.deepEqual(result(root, body).content, body);
  } finally {
    writeFileSync(file, text);
  }
  const current = join(root, 'kb.workspace.json');
  const mapping = JSON.parse(readFileSync(current));
  writeFileSync(current, JSON.stringify({ ...mapping, sources: mapping.sources.slice(1) }));
  assert.equal(result(root, body, 1, 3).content, undefined);
  assert.equal(invoke(root, ['resume', task.task], 3).candidate, undefined);
  submit(root, body, 3);
});

function interrupt(root, args, before, input) {
  const hook = join(base, 'fault.mjs');
  writeFileSync(hook, `import { DatabaseSync } from 'node:sqlite';
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'COMMIT' && ${before}) process.exit(71);
      exec.call(this, sql);
      if (sql === 'COMMIT') process.exit(72);
    };`);
  const fault = spawnSync(process.execPath, [
    '--import', pathToFileURL(hook).href, join(root, 'kit/cli/kb.mjs'), root, ...args,
  ], { cwd, input, encoding: 'utf8', timeout: 30_000 });
  assert.equal(fault.status, before ? 71 : 72, fault.stderr);
  assert.equal(fault.stdout, '');
}

test('an interrupted first build leaves an empty workspace that can still build', () => {
  const root = workspace('首次中断');
  interrupt(root, ['build', '--source', '手册', '--goal-file', '目标.txt'], true);
  assert.deepEqual(invoke(root, ['status']).tasks, []);
  assert.deepEqual(invoke(root, ['doctor']).tasks, []);
  build(root);
  assert.equal(invoke(root, ['status']).tasks.length, 1);
});

test('ordinary path spelling reuses one evidence entry and file locking affects only the dependent task', async t => {
  const root = workspace('占用');
  const path = join(notes, 'policy.txt');
  writeFileSync(path, '内部条件');
  t.after(() => unlinkSync(path));
  const first = build(root);
  const observed = read(root, first, '手册', 'policy.txt');
  const alias = read(root, first, '手册', 'Policy.txt');
  assert.equal(alias.evidence, observed.evidence);
  assert.equal(alias.input, observed.input);
  assert.equal(alias.path, observed.path);
  const body = candidate(first, observed);
  submit(root, body);
  const other = invoke(root, ['build', '--source', '仓库', '--goal-file', '-'], 0, '独立调查');
  const lock = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$f=[IO.File]::Open($env:KB_LOCK_FILE, "Open", "Read", "None"); ' +
    'try { [Console]::WriteLine("ready"); [void][Console]::ReadLine() } finally { $f.Dispose() }',
  ], { env: { ...process.env, KB_LOCK_FILE: path }, timeout: 30_000 });
  const closed = once(lock, 'close');
  let partial;
  try {
    const [ready] = await once(lock.stdout, 'data');
    assert.equal(ready.toString().trim(), 'ready');
    for (const cmd of ['status', 'doctor']) {
      const report = invoke(root, [cmd]);
      assert.equal(report.tasks.length, 2);
      assert.equal(report.tasks[0].next, null);
      assert.equal(report.tasks[0].goal, undefined);
      assert.equal(report.tasks[1].task, other.task);
      assert.equal(report.tasks[1].next.question, '独立调查');
    }
    assert.equal(invoke(root, ['resume', first.task], 5).candidate, undefined);
    assert.equal(result(root, body, 1, 5).content, undefined);
    partial = build(root);
    assert.match(partial.gaps.join(' '), /policy\.txt/);
    assert.equal(read(root, partial).content, text);
  } finally {
    lock.stdin.end();
    await closed;
  }
  const missed = invoke(root, ['read', partial.task, '--item', partial.next.item, '--source', '手册', '--path', 'Policy.txt'], 4);
  assert.match(missed.gaps.join(' '), /建任务时未读取/);
  assert.equal(read(root, partial, '手册', '不存在.txt').result, 'not_found');
  assert.deepEqual(result(root, body).content, body);
});

test('the database survives interruption before commit and loss of the response after commit', () => {
  const root = workspace('中断');
  const task = build(root);
  const body = candidate(task, read(root, task));
  body.claims[0].text += '延伸说明'.repeat(180_000);
  for (const before of [true, false]) {
    interrupt(root, submitArgs(body), before, JSON.stringify(body));
    const resumed = invoke(root, ['resume', task.task]);
    assert.equal(resumed.next.revision, before ? 0 : 1);
    assert.equal(resumed.previous.length, before ? 0 : 1);
    if (before) result(root, body, 1, 2);
  }
  assert.equal(submit(root, body).revision, 1);
  assert.deepEqual(result(root, body).content, body);
});

function concurrent(root, body) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ComSpec, command(root, submitArgs(body)), {
      cwd, windowsVerbatimArguments: true, timeout: 30_000,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      try {
        resolve({ code, response: JSON.parse(stdout), body });
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(body));
  });
}

test('competing submissions preserve both candidates and never replace the winner', async () => {
  const root = workspace('竞争');
  const task = build(root);
  const body = candidate(task, read(root, task));
  const other = { ...body, unknown: ['值班安排待核'] };
  const results = await Promise.all([concurrent(root, body), concurrent(root, other)]);
  const winner = results.find(item => item.code === 0);
  const conflict = results.find(item => item.code === 4);
  assert.equal(winner.response.revision, 1);
  assert.equal(conflict.response.result, 'revision_conflict');
  assert.equal(submit(root, conflict.body, 4).replay, true);
  const status = invoke(root, ['status', task.task]);
  assert.deepEqual(status.conflicts, [conflict.body]);
  assert.deepEqual(result(root, body).content, winner.body);
  assert.equal(status.previous.length, 1);
  writeFileSync(file, '变化后的流程');
  try {
    const replay = submit(root, conflict.body, 4);
    assert.equal(replay.result, 'revision_conflict');
    assert.equal(replay.replay, true);
    assert.equal(replay.next, null);
    assert.deepEqual(invoke(root, ['status', task.task]).conflicts, [conflict.body]);
  } finally {
    writeFileSync(file, text);
  }
});

test('a Git checkout never replaces the pinned object, and a changed formal baseline blocks submission', () => {
  const root = workspace('版本');
  const task = build(root);
  git(repo, 'switch', '-qc', 'updated');
  writeFileSync(gitFile, '工作树已变化');
  git(repo, 'commit', '-qam', 'changed');
  writeFileSync(gitFile, '未提交的变化');
  const initial = read(root, task, '仓库', '交接.txt');
  assert.equal(initial.content, '原始交接');
  assert.equal(initial.version, fixed);
  const body = candidate(task, initial);
  assert.equal(submit(root, body).revision, 1);
  git(target, 'commit', '-qm', 'formal', '--allow-empty');
  const replay = submit(root, body);
  assert.equal(replay.revision, 1);
  assert.equal(replay.replay, true);
  assert.equal(replay.next, null);
  assert.match(replay.gaps.join(' '), /知识基线已变化/);
  submit(root, { ...body, revision: 1 }, 4);
  assert.equal(invoke(root, ['resume', task.task]).result, 'paused');
  assert.deepEqual(result(root, body).content, body);
});
