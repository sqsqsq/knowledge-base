import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { releaseInputs } from '../scripts/release.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-11-'));
after(() => rmSync(base, { recursive: true, force: true }));

const archive = packageWorkspace(base);
const system32 = join(process.env.SystemRoot, 'System32');
const a = join(base, '知识 甲');
const b = join(base, '知识 乙');
const first = join(base, '登记 甲');
const second = join(base, '登记 乙');
const cwd = join(base, '业务 项目');
mkdirSync(cwd);
writeFileSync(join(cwd, '保留.txt'), '业务原件');
for (const root of [a, b, first, second]) {
  mkdirSync(root);
  execFileSync(join(system32, 'tar.exe'), ['-xf', archive, '-C', root]);
  for (const name of ['.kb', '.git', 'kb.workspace.json', '.opencode']) {
    assert.ok(!readdirSync(root).includes(name));
  }
}

function snapshot(allowed) {
  return readdirSync(base, { recursive: true }).sort().filter(name => !allowed.includes(join(base, name))).map(name => {
    const path = join(base, name);
    const stat = statSync(path, { bigint: true });
    return stat.isDirectory() ? [name] : [name, stat.mtimeNs, readFileSync(path)];
  });
}

function invoke(root, args, code, result, { input, writes = false } = {}) {
  const allowed = writes ? [join(root, '.kb'), join(root, 'kb.workspace.json')] : [];
  const before = snapshot(allowed);
  const env = { ...process.env };
  delete env.NoDefaultCurrentDirectoryInExePath;
  // Only controlled test arguments are passed to the Windows batch launcher.
  const command = [join(root, 'kb.cmd'), ...args].map(arg => '"' + arg + '"').join(' ');
  const run = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
    cwd,
    env,
    windowsVerbatimArguments: true,
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  assert.ifError(run.error);
  assert.deepEqual(snapshot(allowed), before, 'unexpected changes outside the registration files');
  const stdout = new TextDecoder('utf-8', { fatal: true }).decode(run.stdout);
  assert.equal(run.status, code, stdout + run.stderr.toString());
  const response = JSON.parse(stdout);
  assert.equal(response.result, result);
  assert.ok(response.workspace === null || typeof response.workspace === 'string');
  if (result === 'not_initialized' || result === 'target_conflict') assert.equal(response.workspace, null);
  assert.ok(Array.isArray(response.gaps));
  assert.ok(response.next);
  for (const field of Object.values(response).flat()) {
    if (typeof field === 'string') assert.ok(!field.includes(base));
  }
  return response;
}

test('a launcher must reject another root before reading status', () => {
  const response = invoke(a, ['status', '--json', '--workspace', b], 2, 'target_conflict');
  assert.ok(response.gaps.some(gap => gap.trim()));
});

test('status outside the workspace leaves both roots and the caller untouched', () => {
  assert.deepEqual(invoke(a, ['status', '--json'], 0, 'not_initialized'), {
    workspace: null, result: 'not_initialized', gaps: [], next: 'init',
  });
  const doctor = invoke(a, ['doctor', '--json'], 0, 'not_initialized');
  assert.equal(doctor.hosts, 'unverified');
  assert.equal(doctor.runtime, process.version);
});

test('the launcher ignores a node.exe in the business directory', t => {
  const localNode = join(cwd, 'node.exe');
  copyFileSync(join(system32, 'hostname.exe'), localNode);
  t.after(() => rmSync(localNode));
  invoke(a, ['status', '--json'], 0, 'not_initialized');
});

test('the same root can be selected by absolute or caller-relative path', () => {
  invoke(b, ['status', '--json', '--workspace', b], 0, 'not_initialized');
  invoke(a, ['status', '--workspace', '..\\知识 甲\\.', '--json'], 0, 'not_initialized');
  const alias = join(base, '甲的链接');
  symlinkSync(a, alias, 'junction');
  invoke(a, ['status', '--json', '--workspace', alias], 0, 'not_initialized');
  invoke(b, ['status', '--json', '--workspace', alias], 2, 'target_conflict');
});

test('invalid arguments never fall back to empty status or a write operation', () => {
  for (const args of [
    [], ['unknown'], ['status', '--unknown'], ['status', '--apply'],
    ['status', '--workspace'], ['status', '--workspace', ''],
    ['status', '--workspace', '--json'], ['status', '--workspace', a, '--workspace', b],
    ['status', '--workspace', '保留.txt'], ['status', '--workspace', '缺少目录'],
    ['status', 'task', 'extra'], ['status', '--json', '--json'],
    ['init', '--config-file', '-', '--apply', 'extra'], ['submit', 'task', '--apply'],
  ]) {
    invoke(a, args, 2, 'invalid_arguments');
  }
});

test('known but unavailable operations report a gap and do not write', () => {
  for (const args of [
    ['publish', '--target', 'platform', '--revision', 'v1'],
  ]) {
    invoke(a, [...args, '--json'], 5, 'unavailable');
  }
});

test('a configuration entry blocks empty status, even when it cannot be read as a file', () => {
  writeFileSync(join(a, 'kb.workspace.json'), '{}');
  mkdirSync(join(b, 'kb.workspace.json'));
  invoke(a, ['status', '--json'], 5, 'unavailable');
  invoke(b, ['status', '--json'], 5, 'unavailable');
  invoke(a, ['status', '--json', '--workspace', b], 2, 'target_conflict');
  invoke(a, ['init', '--config-file', '-', '--apply'], 5, 'unavailable', {
    input: JSON.stringify({ format: 1, sources: [] }),
  });
});

const sources = [
  { id: '一', kind: 'git', root: '../来源 一' },
  { id: '二', kind: 'git', root: '../来源 二' },
  { id: '资料', kind: 'directory', root: '../材料' },
];
const knowledge = { id: '共享', root: '../知识仓', ref: 'refs/heads/main' };
const config = { format: 1, sources, knowledge };
const init = ['init', '--config-file', '-', '--json'];
const apply = [...init, '--apply'];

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

test('the package has local guidance for each supported host', () => {
  for (const root of [first, second]) {
    for (const path of ['使用说明.md', 'AGENTS.md', '.agents/kb/guide.md', '.pi/prompts/kb.md',
      ...['claude', 'codex', 'dsh', 'pi'].map(host => '.' + host + '/skills/kb/SKILL.md')]) {
      const text = readFileSync(join(root, path), 'utf8');
      assert.ok(text.includes(path === '使用说明.md' || path === '.agents/kb/guide.md' ? 'kb.cmd' : '.agents/kb/guide.md'));
      assert.doesNotMatch(text, /研发仓|合成演练|\.opencode|\bkb (ask|build|submit)\b/);
    }
    const guide = readFileSync(join(root, '.agents/kb/guide.md'), 'utf8');
    for (const instruction of ['.\\kb.cmd status --json', './kb.cmd status --json', '每次只调用一条命令', '状态未核实']) {
      assert.ok(guide.includes(instruction));
    }
  }
});

test('preview is read-only and registration distinguishes two workspaces sharing a source', () => {
  mkdirSync(join(base, 'hooks'));
  for (const entry of [...sources, knowledge]) {
    const root = join(first, entry.root);
    mkdirSync(root);
    if (entry.kind !== 'directory') {
      git(root, 'init', '-q', '-b', 'main', '--template=' + join(base, 'hooks'));
      if (entry !== knowledge) git(root, 'commit', '-qm', 'source', '--allow-empty');
    }
  }
  writeFileSync(join(cwd, '登记.json'), JSON.stringify(config));
  const preview = invoke(first, ['init', '--config-file', '登记.json', '--json'], 0, 'preview');
  assert.equal(preview.workspace, null);
  assert.equal(preview.knowledge.status, 'empty');
  assert.deepEqual(preview.sources.map(s => s.status), ['readable', 'readable', 'empty']);
  assert.deepEqual(invoke(first, init, 0, 'preview', { input: JSON.stringify(config) }), preview);
  const registered = invoke(first, apply, 0, 'applied', { input: JSON.stringify(config), writes: true });
  assert.ok(registered.workspace);
  assert.deepEqual(readdirSync(join(first, '.kb')), []);
  assert.equal(JSON.parse(readFileSync(join(first, 'kb.workspace.json'))).workspace, registered.workspace);
  const other = invoke(second, apply, 0, 'applied', {
    input: JSON.stringify({ format: 1, sources: [sources[0]] }), writes: true,
  });
  assert.notEqual(other.workspace, registered.workspace);
  assert.equal(other.knowledge.status, 'not_configured');
  assert.equal(invoke(second, ['status'], 0, 'ok').sources.length, 1);
  const status = invoke(first, ['status', '--json'], 0, 'ok');
  assert.equal(status.workspace, registered.workspace);
  assert.deepEqual(status.tasks, []);
  assert.equal(invoke(first, apply, 0, 'unchanged', { input: JSON.stringify(config) }).workspace, registered.workspace);
  const absolute = entry => ({ ...entry, root: resolve(first, entry.root) });
  const equivalent = { ...config, sources: sources.map(absolute), knowledge: absolute(knowledge) };
  assert.equal(invoke(first, apply, 0, 'unchanged', { input: JSON.stringify(equivalent) }).workspace, registered.workspace);
  assert.equal(invoke(first, ['doctor'], 0, 'ok').workspace, registered.workspace);
  invoke(first, [...apply, '--workspace', second], 2, 'target_conflict', { input: JSON.stringify(config) });

  writeFileSync(join(second, '.kb', '保留.txt'), '原有工作');
  const extended = { format: 1, sources: [absolute(sources[0]), absolute(sources[2])], knowledge };
  const amended = invoke(second, apply, 0, 'applied', { input: JSON.stringify(extended), writes: true });
  assert.equal(amended.workspace, other.workspace);
  assert.deepEqual(amended.changes.sources.map(s => s.id), ['资料']);
  const saved = JSON.parse(readFileSync(join(second, 'kb.workspace.json')));
  assert.equal(saved.sources[0].root, JSON.parse(readFileSync(join(first, 'kb.workspace.json'))).sources[0].root);
  assert.equal(saved.sources[1].root, absolute(sources[2]).root);
  const relative = { ...extended, sources: [sources[0], sources[2]], knowledge: absolute(knowledge) };
  assert.equal(invoke(second, apply, 0, 'unchanged', { input: JSON.stringify(relative) }).workspace, other.workspace);
  assert.equal(invoke(second, ['status'], 0, 'ok').knowledge.status, 'empty');
});

test('bad input and overlapping mappings cannot replace an identity or touch another root', t => {
  const alias = join(base, '指向甲');
  symlinkSync(first, alias, 'junction');
  t.after(() => unlinkSync(alias));
  for (const input of ['', '{', Buffer.from([255]), JSON.stringify({ ...config, workspace: 'self' }),
    JSON.stringify({ format: 1, sources: [sources[0], sources[0]] }),
    JSON.stringify({ ...config, knowledge: { ...knowledge, ref: 'HEAD' } }),
    JSON.stringify({ ...config, knowledge: { ...knowledge, ref: 'refs/heads/main^' } })]) {
    invoke(first, apply, 2, 'invalid_arguments', { input });
  }
  invoke(first, ['init', '--apply'], 2, 'invalid_arguments');
  for (const root of ['.', '../指向甲', '../材料', '..']) {
    invoke(first, apply, 3, 'out_of_scope', {
      input: JSON.stringify({ ...config, knowledge: { ...knowledge, root } }),
    });
  }
  invoke(first, apply, 2, 'configuration_conflict', {
    input: JSON.stringify({ ...config, sources: sources.slice(1) }),
  });
  invoke(first, apply, 2, 'configuration_conflict', {
    input: JSON.stringify({ ...config, sources: [sources[1], sources[0]].map((s, i) => ({ ...s, id: sources[i].id })) }),
  });
  const nested = { id: '子目录', kind: 'directory', root: '../材料/子目录' };
  mkdirSync(join(first, nested.root));
  invoke(first, apply, 3, 'out_of_scope', {
    input: JSON.stringify({ ...config, sources: [...sources, nested] }),
  });
  rmdirSync(join(first, nested.root));
  invoke(first, apply, 2, 'invalid_arguments', {
    input: JSON.stringify({ ...config, sources: [...sources, { ...nested, root: '../来源缺失' }] }),
  });
});

test('registration rejects damaged identifiers and non-directories and reports unsupported linked worktrees', () => {
  const root = join(base, 'ascii');
  mkdirSync(root);
  const source = { id: '资料', kind: 'directory', root: '../ascii' };
  for (const id of ['??', '资\uFFFD料']) {
    invoke(first, apply, 2, 'invalid_arguments', {
      input: JSON.stringify({ format: 1, sources: [{ ...source, id }] }),
    });
  }
  const file = { ...source, root: '../业务 项目/保留.txt' };
  const invalid = invoke(first, apply, 2, 'invalid_arguments', {
    input: JSON.stringify({ format: 1, sources: [file] }),
  });
  assert.equal(invalid.sources[0].status, 'not_directory');
  git(join(first, sources[0].root), 'worktree', 'add', '-q', '-b', 'linked', join(base, '关联工作树'));
  const linked = { id: '关联', kind: 'git', root: '../关联工作树' };
  const preview = invoke(first, init, 2, 'invalid_arguments', {
    input: JSON.stringify({ format: 1, sources: [sources[0], linked] }),
  });
  assert.deepEqual(preview.sources.map(s => s.status), ['readable', 'unsupported_gitfile']);
});

test('status tracks the formal commit, distinguishes a missing ref and checks sources independently', () => {
  const root = join(first, knowledge.root);
  git(root, 'commit', '-qm', 'formal', '--allow-empty');
  const commit = git(root, 'rev-parse', 'HEAD');
  git(root, 'switch', '-qc', 'candidate');
  git(root, 'commit', '-qm', 'candidate', '--allow-empty');
  assert.notEqual(git(root, 'rev-parse', 'HEAD'), commit);
  const status = invoke(first, ['status'], 0, 'ok');
  assert.equal(status.knowledge.commit, commit);
  git(root, 'branch', '-D', 'main');
  git(root, 'branch', 'refs/heads/main');
  assert.throws(() => git(root, 'show-ref', '--verify', '--quiet', knowledge.ref), { status: 1 });
  rmdirSync(join(base, '材料'));
  const doctor = invoke(first, ['doctor', '--json'], 0, 'ok');
  assert.equal(doctor.knowledge.status, 'missing_ref');
  assert.equal(doctor.knowledge.commit, undefined);
  assert.deepEqual(doctor.sources.map(s => s.status), ['readable', 'readable', 'missing']);
  assert.ok(doctor.gaps.length >= 2);
  assert.deepEqual(doctor.tasks, []);
});

test('build and packaging run through a junction to the project', t => {
  const project = join(base, 'project');
  const alias = join(base, 'alias');
  const modules = join(project, 'node_modules');
  const dist = join(project, 'dist');
  mkdirSync(dist, { recursive: true });
  for (const name of releaseInputs()) {
    const destination = join(project, name);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(name, destination);
  }
  symlinkSync(resolve('node_modules'), modules, 'junction');
  t.after(() => unlinkSync(modules));
  symlinkSync(project, alias, 'junction');
  t.after(() => unlinkSync(alias));

  const priorZip = join(dist, 'kb-workspace.zip');
  writeFileSync(priorZip, 'old');
  execFileSync(process.execPath, [join('scripts', 'build.mjs')], { cwd: alias });
  const { archive: reported } = JSON.parse(execFileSync(process.execPath, [join('scripts', 'package-workspace.mjs')], {
    cwd: alias, encoding: 'utf8',
  }));
  const { version, source } = JSON.parse(readFileSync(join(dist, 'workspace', 'kit', 'version.json'), 'utf8'));
  const zip = join(dist, 'releases', version + '-' + source.fingerprint, 'kb-workspace.zip');
  assert.equal(realpathSync(reported), realpathSync(zip));
  assert.equal(readFileSync(priorZip, 'utf8'), 'old');
  const launcher = readFileSync(join(dist, 'workspace', 'kb.cmd'));
  assert.deepEqual(launcher, readFileSync('src/cli/kb.cmd'));
  assert.deepEqual(execFileSync(join(system32, 'tar.exe'), ['-xOf', zip, 'kb.cmd']), launcher);
});
