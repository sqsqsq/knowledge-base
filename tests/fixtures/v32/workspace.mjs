import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageAccess } from '../../../scripts/package-access.mjs';
import { packageWorkspace } from '../../../scripts/package-workspace.mjs';

export const json = path => JSON.parse(readFileSync(path, 'utf8'));
export const load = (root, name) => import(pathToFileURL(join(root, 'kit', name + '.mjs')).href);
export const integrationVersion = 'kb-v32-public-fixture';

export function launch(cwd, entry, args = [], input, overrides = {}) {
  const command = [entry, ...args].map(value => `"${value}"`).join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `"${command}"`], {
    cwd, input, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, KB_NODE_EXE: process.execPath, ...overrides },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.ok(result.stdout, `${entry} ${args.join(' ')}: ${result.status}\n${result.stderr}`);
  return { code: result.status, body: JSON.parse(result.stdout) };
}

export function unpackProducts(t) {
  const parent = realpathSync(process.env.KB_V32_TEST_TMP ?? tmpdir());
  const base = mkdtempSync(join(parent, 'kb-v32-'));
  t.after(() => rmSync(base, { force: true, recursive: true, maxRetries: 3 }));
  const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
  const packages = join(base, 'packages');
  const workspaceArchive = packageWorkspace(packages);
  const accessArchive = packageAccess(packages);
  for (const pack of [workspaceArchive, accessArchive]) {
    const members = execFileSync(tar, ['-tf', pack], { encoding: 'utf8' });
    assert.doesNotMatch(members, /(?:^|\/)(?:fixtures|evaluation|tests|reports)(?:\/|$)|\.sqlite$/m);
    if (pack === accessArchive) assert.doesNotMatch(members, /(?:^|\/)(?:workspace\.mjs|kb\.cmd|try-read[^/]*\.mjs)$/m);
  }
  const extract = (zip, root) => {
    mkdirSync(root);
    execFileSync(tar, ['-xf', zip, '-C', root]);
    return root;
  };
  const access = extract(accessArchive, join(base, 'access'));
  const hooks = join(base, 'hooks');
  mkdirSync(hooks);
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(gitEnv, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' });
  const git = (cwd, ...args) => execFileSync('git.exe', ['-c', `core.hooksPath=${hooks}`, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Synthetic Reviewer', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    ...args], { cwd, env: gitEnv, encoding: 'utf8' }).trimEnd();

  function sandbox(label) {
    const root = join(base, label);
    mkdirSync(root);
    const w = extract(workspaceArchive, join(root, 'W'));
    const grantedSources = [];
    const k = join(root, 'K');
    mkdirSync(k);
    git(k, 'init', '-q', '-b', 'main', '--template=' + hooks);
    git(k, 'commit', '-q', '--allow-empty', '-m', 'Empty test knowledge');
    const run = (args, input, code = 0) => {
      const { code: actual, body } = launch(root, join(w, 'kb.cmd'), [...args, '--json'],
        input !== undefined && typeof input !== 'string' ? JSON.stringify(input) : input);
      assert.equal(actual, code, `${args.join(' ')}: ${JSON.stringify(body)}`);
      return body;
    };
    function source(id, files, kind = 'directory') {
      const path = join(root, id);
      mkdirSync(path);
      for (const [name, from] of Object.entries(files)) copyFileSync(from, join(path, name));
      grantedSources.push({ id, version: integrationVersion, paths: Object.keys(files) });
      if (kind === 'git') {
        git(path, 'init', '-q', '-b', 'main', '--template=' + hooks);
        git(path, 'add', '--', '.');
        git(path, 'commit', '-qm', 'Fixed source material');
      }
      return { id, root: path, kind };
    }
    function init(sources) {
      const config = { format: 1, knowledge: { id: label, root: k, ref: 'refs/heads/main' }, sources,
        authoring: { identity: { strategy: 'anchored-local/1', namespace: label, period: 'initial' } } };
      writeFileSync(join(w, 'kb.sources.json'), JSON.stringify({ format: 1, version: integrationVersion, sources: grantedSources }));
      assert.equal(run(['init', '--config-file', '-', '--apply'], config).result, 'applied');
    }
    return { label, root, w, k, git: (...args) => git(k, ...args), run, source, init };
  }
  return { base, access, sandbox };
}

export function author(run, task) {
  const review = () => run(['review', task, '--summary']);
  const trial = (body, exitCode) => run(['try-read', task, '--request-file', '-'], body, exitCode);
  function form(request, intents, { at = review().writeRevision, mode = 'apply', group = 'workflow' } = {}) {
    assert.equal(typeof at, 'string', 'review --summary must return a usable writeRevision');
    return [`request: ${request}`, `at: ${at}`, `mode: ${mode}`, ...intents.flatMap(([id, op, fields]) => [
      `## ${id} ${op}`, `group: ${group}`, ...Object.entries(fields).flatMap(([name, values]) =>
        [values].flat().map(value => `${name}: ${value}`)),
    ])].join('\n');
  }
  const write = input => run(['write', task, '--request-file', '-'], input);
  return { review, trial, form, write };
}

export async function manage(sandbox, tryRead) {
  const { assembleManagedWorkspace } = await load(sandbox.w, 'api/managed-workspace');
  const raw = () => ({ status: 'raw', reason: 'inactive' });
  return assembleManagedWorkspace(sandbox.w, { version: integrationVersion }, { select: raw, recheck: raw }, {
    conventionWorkspaceV: 1, tryRead, grant: (_pin, op) => op === 'review' ? { actor: 'test-reviewer', scope: 'local-test-K' } : undefined,
  });
}

export async function mergePatch(sandbox, task, prepared) {
  assert.equal(prepared.result, 'prepared', JSON.stringify(prepared));
  const managed = await manage(sandbox);
  const checked = await managed.beforeMerge(task, prepared.key);
  assert.equal(sandbox.git('rev-parse', 'HEAD'), checked.base);
  const patch = join(sandbox.w, checked.patch);
  sandbox.git('apply', '--check', patch);
  sandbox.git('apply', patch);
  sandbox.git('add', '--', 'kb');
  sandbox.git('commit', '-qm', 'Adopt reviewed source observations');
  return sandbox.git('rev-parse', 'HEAD');
}
