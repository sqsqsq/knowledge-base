import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { createHash } from 'node:crypto';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { packageAccess } from '../scripts/package-access.mjs';
import { release, releaseDirectory } from '../scripts/release.mjs';
import { buildWorkspace, checkAccessKit } from '../scripts/build.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-44-'));
after(() => rmSync(base, { recursive: true, force: true }));
const cwd = join(base, '项目 目录');
const source = join(base, '获准 来源');
mkdirSync(cwd);
mkdirSync(source);
const workspace = packageWorkspace(join(base, 'working'));
const access = packageAccess(join(base, 'access'));
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
function install(name, archive = workspace) {
  const root = join(base, name);
  mkdirSync(root);
  execFileSync(tar, ['-xf', archive, '-C', root]);
  return root;
}
const env = { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
  TEMP: base, TMP: base, PATH: join(process.env.SystemRoot, 'System32'), KB_NODE_EXE: process.execPath };
function invoke(root, args, body, code = 0, extra = {}, command = 'kb.cmd') {
  const line = [join(root, command), ...args].map(item => '"' + item + '"').join(' ');
  const run = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + line + '"'], {
    cwd, input: body, encoding: 'utf8', env: { ...env, ...extra }, windowsVerbatimArguments: true, timeout: 45000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, code, run.stdout + run.stderr);
  return run.stdout ? JSON.parse(run.stdout) : run.stderr;
}

test('the two packages have one version record and work without the development PATH', async () => {
  const w = install('工作 入口');
  const a = install('只读 入口', access);
  const meta = root => JSON.parse(readFileSync(join(root, root === a ? 'release.json' : 'kit/version.json'), 'utf8'));
  assert.deepEqual(meta(w), release(true));
  assert.deepEqual(meta(a), release(false));
  assert.deepEqual(meta(a).source, meta(w).source);
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(meta(w).version, manifest.version);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  const { capabilities } = await import(pathToFileURL(join(w, 'kit/api/workspace.mjs')));
  const { capabilities: accessCapabilities } = await import(pathToFileURL(join(a, 'kit/api/access.mjs')));
  assert.equal(meta(w).useCheckV, 1);
  assert.equal(meta(w).useCheckV, capabilities.useCheckV);
  assert.equal(meta(w).handoffCompareV, 1);
  assert.equal(meta(w).handoffCompareV, capabilities.handoffCompareV);
  for (const command of ['try-read', 'organize']) assert.ok(meta(w).commands.includes(command));
  for (const added of ['proseV', 'workingV', 'layoutV', 'domainWriteV']) assert.deepEqual([meta(w)[added], capabilities[added]], [1, 1], added);
  assert.deepEqual([meta(w).domainV, meta(a).domainV, accessCapabilities.domainV], [1, 1, 1]);
  for (const authoring of ['useCheckV', 'handoffCompareV', 'proseV', 'workingV', 'layoutV', 'domainWriteV']) {
    assert.ok(!Object.hasOwn(meta(a), authoring));
    assert.ok(!Object.hasOwn(accessCapabilities, authoring));
  }
  assert.ok(!Object.hasOwn(meta(a), 'commands'));
  assert.equal(meta(a).role, 'access');
  assert.equal(meta(w).role, 'workspace');
  assert.equal(meta(a).distribution, 'archive');
  assert.equal(meta(w).distribution, 'archive');
  assert.equal(releaseDirectory(meta(w)), releaseDirectory(meta(a)));
  assert.notEqual(releaseDirectory(meta(a)), releaseDirectory({ ...meta(a), source: { fingerprint: 'f'.repeat(64) } }));
  assert.ok(!existsSync(join(a, 'kit/version.json')));
  assert.ok(existsSync(join(w, 'kit/publication/ledger.mjs')));
  assert.ok(!existsSync(join(a, 'kit/publication/ledger.mjs')));
  checkAccessKit(join(a, 'kit'));
  const workspaceRules = readFileSync(join(w, 'kit/rules/catalog.json'), 'utf8');
  assert.equal(readFileSync(join(a, 'kit/rules/catalog.json'), 'utf8'), workspaceRules);
  assert.ok(Object.values(JSON.parse(workspaceRules)).every(rule => !Object.hasOwn(rule, 'contrast')));
  assert.ok(!readdirSync(a, { recursive: true }).some(name => /(?:node_modules|\.kb|\.agents)/.test(name)));
  assert.ok(existsSync(join(w, 'kit/api/workspace.d.mts')));
  assert.ok(existsSync(join(a, 'kit/api/access.d.mts')));
  const guide = '.agents/kb/guide.md';
  const trialGuide = '.agents/kb/try-read.md';
  const conventionGuide = '.agents/kb/conventions.md';
  const conventionCli = 'kit/cli/kb-conventions.mjs';
  assert.ok(readFileSync(join(w, 'AGENTS.md'), 'utf8').includes(guide));
  assert.match(readFileSync(join(w, guide), 'utf8'), /\]\(conventions\.md\)/);
  assert.match(readFileSync(join(w, guide), 'utf8'), /\]\(try-read\.md\)/);
  assert.match(readFileSync(join(w, trialGuide), 'utf8'), /try-read[^\r\n]*--check/);
  assert.ok(readFileSync(join(w, '使用说明.md'), 'utf8').includes(conventionGuide));
  assert.match(readFileSync(join(w, conventionGuide), 'utf8'), /kit[\\/]cli[\\/]kb-conventions\.mjs/);
  assert.ok(existsSync(join(w, conventionCli)));
  assert.ok(!existsSync(join(a, conventionGuide)));
  assert.ok(!existsSync(join(a, conventionCli)));
  assert.equal(invoke(w, ['status', '--json']).result, 'not_initialized');
  assert.equal(invoke(w, ['doctor', '--json']).runtime, process.version);
  assert.match(invoke(w, ['status'], undefined, 5, { KB_NODE_EXE: 'node.exe' }), /Node.js 24/);
  assert.match(invoke(a, [], '', 5, { KB_NODE_EXE: undefined }, 'kb-access.cmd'), /Node.js 24/);
  assert.match(invoke(w, ['status'], undefined, 5, { KB_NODE_EXE: undefined }), /Node.js 24/);
  assert.match(invoke(a, [], '', 5, { KB_NODE_EXE: 'node.exe' }, 'kb-access.cmd'), /Node.js 24/);
  const defaultPath = { KB_NODE_EXE: undefined, PATH: process.env.Path };
  assert.equal(invoke(w, ['status'], undefined, 0, defaultPath).result, 'not_initialized');
  assert.equal(invoke(a, [], JSON.stringify({ v: 1, target: 'missing', requestId: 'test', op: 'list' }),
    3, defaultPath, 'kb-access.cmd').status, 'denied');
  const origin = '---\nid: step\ntype: Capability\nname: 登记\n---\n';
  writeFileSync(join(source, 'step.md'), origin);
  const mapping = { format: 1, targets: [{ id: 'shared', root: source, snapshot: 'M1', files: [
    { path: 'step.md', sha256: createHash('sha256').update(origin).digest('hex') },
  ] }] };
  writeFileSync(join(a, 'kb.targets.json'), JSON.stringify(mapping));
  const answer = invoke(a, [], JSON.stringify({ v: 1, target: 'shared', requestId: 'one', op: 'context', question: '登记' }), 0, {}, 'kb-access.cmd');
  assert.equal(answer.snapshot, 'M1');
  assert.ok(answer.items[0].content.includes('登记'));
});

function setup(name) {
  const old = install(name);
  writeFileSync(join(source, 'notes.md'), '# 制度\n\n现行条款 1　登记后交接。\n');
  const registration = invoke(old, ['init', '--config-file', '-', '--apply'], JSON.stringify({
    format: 1, sources: [{ id: '资料', kind: 'directory', root: '../获准 来源' }],
  }));
  const task = invoke(old, ['build', '--source', '资料', '--goal-file', '-'], '谁负责交接？');
  const result = { task: task.task, workspace: registration.workspace, item: task.next.item,
    input: task.next.input, revision: 0, unknown: ['责任待核'] };
  const reply = invoke(old, ['submit', task.task, '--item', task.next.item, '--file', '-'], JSON.stringify(result));
  assert.equal(reply.revision, 1);
  return { old, task, result };
}
const args = (from, identity) => ['migrate', '--from', from, '--workspace-id', identity];

test('a scattered development build carries its own distribution marker', () => {
  const unpacked = join(base, '本机构建');
  buildWorkspace(unpacked);
  const info = JSON.parse(readFileSync(join(unpacked, 'kit/version.json'), 'utf8'));
  assert.deepEqual(info, release(true, 'build'));
  assert.equal(info.source.fingerprint, release(true).source.fingerprint);
  assert.equal(invoke(unpacked, ['doctor']).version, info.version);
});

test('processing follows nested runtime resources across moves and separates them from release metadata', () => {
  const { old, task } = setup('处理目录 一');
  const moved = join(base, '处理目录 二');
  const kit = join(old, 'kit');
  const resource = join(kit, 'rules', 'nested', 'tables', 'policy.json');
  mkdirSync(join(kit, 'rules', 'nested', 'tables'), { recursive: true });
  writeFileSync(resource, JSON.stringify({ policy: 'one' }));
  const options = ['build', '--source', '资料', '--goal-file', '-'];
  const updated = invoke(old, options, '核实处理输入');
  assert.ok(invoke(old, ['resume', task.task]).gaps.includes('处理版本已变化'));

  cpSync(old, moved, { recursive: true });
  assert.ok(!invoke(moved, ['resume', updated.task]).gaps.includes('处理版本已变化'));
  const version = join(moved, 'kit', 'version.json');
  const meta = JSON.parse(readFileSync(version, 'utf8'));
  meta.source.fingerprint = 'f'.repeat(64);
  writeFileSync(version, JSON.stringify(meta));
  assert.ok(!invoke(moved, ['resume', updated.task]).gaps.includes('处理版本已变化'));

  writeFileSync(join(moved, 'kit', 'rules', 'nested', 'tables', 'policy.json'), JSON.stringify({ policy: 'two' }));
  assert.ok(invoke(moved, ['resume', updated.task]).gaps.includes('处理版本已变化'));
});

test('migration accepts a workspace that declares the original single-writer contract', () => {
  const { old, task, result } = setup('兼容旧版');
  const next = install('当前兼容版');
  const version = join(old, 'kit', 'version.json');
  const { distribution, apiVersion, providerOps, targetFormat, handoffCompareV, ...legacy } =
    JSON.parse(readFileSync(version, 'utf8'));
  writeFileSync(version, JSON.stringify(legacy));
  assert.equal(invoke(next, [...args(old, task.workspace), '--apply', '--stopped']).result, 'migrated');
  assert.deepEqual(invoke(next, ['read', task.task, '--result', task.next.item, '--revision', '1']).content, result);
});

test('workspace roots must be disjoint in either direction, including across drives', async () => {
  const root = install('路径判断');
  const { checkRoots } = await import(pathToFileURL(join(root, 'kit/app/migration.mjs')).href);
  const old = 'D:\\旧 工作区';
  const next = 'E:\\新 工作区';
  checkRoots(old, next);
  checkRoots(next, old);
  checkRoots(old, old + ' 另一个');
  for (const [from, to] of [[old, old], [old, old + '\\子目录'], [old + '\\子目录', old]]) {
    assert.throws(() => checkRoots(from, to), error => error.result === 'out_of_scope');
  }
});

test('migration preserves the workspace identity, retired writer and the original receipt', () => {
  const { old, task, result } = setup('原始 工作区');
  const next = install('新根');
  const command = args(old, task.workspace);
  const preview = invoke(next, command);
  assert.equal(preview.result, 'preview');
  assert.ok(!existsSync(join(next, '.kb')));
  assert.equal(invoke(next, [...command, '--apply'], undefined, 2).result, 'invalid_arguments');
  assert.equal(invoke(next, [...command, '--apply', '--stopped']).result, 'migrated');
  assert.equal(invoke(old, ['resume', task.task], undefined, 4).result, 'stale_input');
  const recovered = invoke(next, ['read', task.task, '--result', task.next.item, '--revision', '1']);
  assert.deepEqual(recovered.content, result);
  assert.equal(invoke(next, ['status', task.task]).workspace, task.workspace);
  assert.equal(invoke(next, ['submit', task.task, '--item', task.next.item, '--file', '-'], JSON.stringify(result)).replay, true);
  const back = [...args(next, task.workspace), '--rollback', '--apply', '--stopped'];
  assert.equal(invoke(old, back).result, 'restored');
  assert.equal(invoke(next, ['status'], undefined, 4).result, 'stale_input');
  assert.equal(invoke(old, ['resume', task.task]).next.revision, 1);
});

test('migration refuses an occupied target, incompatible identity and reversal across newer writes', () => {
  const { old, task } = setup('原根 二');
  const dest = install('新版 二');
  const command = [...args(old, task.workspace), '--apply', '--stopped'];
  assert.equal(invoke(dest, args(old, 'different'), undefined, 4).result, 'stale_input');
  writeFileSync(join(dest, 'user.txt'), '我的文件');
  assert.equal(invoke(dest, command, undefined, 4).result, 'stale_input');
  assert.equal(readFileSync(join(dest, 'user.txt'), 'utf8'), '我的文件');
  const clean = install('新 根 三');
  assert.equal(invoke(clean, command).result, 'migrated');
  assert.equal(invoke(clean, command, undefined, 4).result, 'stale_input');
  invoke(clean, ['build', '--source', '资料', '--goal-file', '-'], '新的调查');
  const back = [...args(clean, task.workspace), '--rollback', '--apply', '--stopped'];
  assert.equal(invoke(old, back, undefined, 4).result, 'stale_input');
  assert.equal(invoke(clean, ['status']).tasks.length, 2);
});

test('a managed installation must independently bind the same source scope before migration', () => {
  const old = install('受管 原版');
  const next = install('受管 新版');
  const policy = { format: 1, version: 'p1', sources: [{ id: '资料', version: 's1', paths: ['notes.md'] }] };
  const write = (root, data) => writeFileSync(join(root, 'kb.sources.json'), JSON.stringify(data));
  write(old, policy);
  const registration = invoke(old, ['init', '--config-file', '-', '--apply'], JSON.stringify({
    format: 1, sources: [{ id: '资料', kind: 'directory', root: source }],
  }));
  const task = invoke(old, ['build', '--source', '资料', '--goal-file', '-'], '登记工作');
  const command = args(old, registration.workspace);
  assert.equal(invoke(next, command, undefined, 4).result, 'stale_input');
  write(next, { ...policy, sources: [{ ...policy.sources[0], paths: [] }] });
  assert.equal(invoke(next, command, undefined, 4).result, 'stale_input');
  write(next, policy);
  const original = readFileSync(join(next, 'kb.sources.json'));
  assert.equal(invoke(next, command).result, 'preview');
  assert.equal(invoke(next, [...command, '--apply', '--stopped']).result, 'migrated');
  assert.deepEqual(readFileSync(join(next, 'kb.sources.json')), original);
  assert.equal(invoke(next, ['resume', task.task]).workspace, registration.workspace);
  assert.equal(invoke(next, ['read', task.task, '--item', task.next.item, '--source', '资料', '--path', 'step.md'], undefined, 3).result, 'out_of_scope');
});

test('older packages without a single-writer migration contract cannot be migrated automatically', () => {
  const { old, task } = setup('旧版');
  const next = install('接收目录');
  const version = join(old, 'kit/version.json');
  writeFileSync(version, JSON.stringify({ version: '0.1.0', v: 1, providerV: 1, consume: 'kb.consume/1' }));
  const command = args(old, task.workspace);
  assert.equal(invoke(next, command, undefined, 4).result, 'stale_input');
  assert.equal(invoke(next, [...command, '--apply', '--stopped'], undefined, 4).result, 'stale_input');
  assert.equal(invoke(old, ['status', task.task]).workspace, task.workspace);
  assert.ok(!existsSync(join(next, '.kb')));
});
