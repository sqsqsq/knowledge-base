import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkAccessKit, checkProduct, compile } from '../scripts/build.mjs';
import { packageAll } from '../scripts/package-enterprise.mjs';
import { release, releaseDirectory, releaseInputs, releaseSource } from '../scripts/release.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-m1-'));
after(() => rmSync(base, { recursive: true, force: true }));
const cwd = join(base, 'separate caller');
mkdirSync(cwd);
const system32 = join(process.env.SystemRoot, 'System32');
const env = { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
  TMP: base, TEMP: base, KB_NODE_EXE: process.execPath, PATH: system32 };
const meta = (root, role) => JSON.parse(readFileSync(join(root, role === 'workspace' ? 'kit/version.json' : 'release.json'), 'utf8'));
const w = { edition: 'enterprise', role: 'workspace' };
const a = { edition: 'enterprise', role: 'access' };
const standard = { edition: 'standard', role: 'workspace' };

function invoke(root, launcher, args, request, code = 0, overrides = {}) {
  const line = [join(root, launcher), ...args].map(value => '"' + value + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + line + '"'], {
    cwd, env: { ...env, ...overrides }, input: typeof request === 'string' ? request : JSON.stringify(request),
    encoding: 'utf8', windowsVerbatimArguments: true, timeout: 45000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

const readRequest = { providerV: 2, requestId: 'open-view', op: 'open', target: 'desk', purpose: 'Read equipment issue' };
const kb = (root, args, request, status, options) => invoke(root, 'kb.cmd', args, request, status, options);
const read = (root, request, status, options) => invoke(root, 'kb-access.cmd', [], request, status, options);

test('a renamed TypeScript project keeps its explicit workspace role and cannot pass for access', () => {
  const alias = join(base, 'renamed-workspace.json');
  const output = join(base, 'renamed-build');
  writeFileSync(alias, JSON.stringify({ extends: resolve('tsconfig.json'),
    compilerOptions: { typeRoots: [resolve('node_modules/@types')] } }));
  compile(output, standard, release(standard, 'build'), alias);
  assert.equal(meta(output, 'workspace').role, 'workspace');
  assert.ok(existsSync(join(output, 'kit/cli/kb.mjs')));
  assert.throws(() => checkAccessKit(join(output, 'kit')), /Production file reached/);
});

test('T01–T03: four same-source kits independently start and Enterprise reads a trusted sealed view', async () => {
  const archiveDir = join(base, 'archives');
  const source = releaseSource();
  const archives = packageAll(archiveDir, source);
  assert.deepEqual(archives.map(path => basename(path)), [
    'kb-enterprise-workspace.zip', 'kb-enterprise-access.zip', 'kb-workspace.zip', 'kb-access.zip',
  ]);
  const inputs = releaseInputs();
  for (const input of ['.gitattributes', 'package-lock.json', 'src/api/enterprise-access.mts',
    'tsconfig.enterprise-access.json', 'skills/enterprise/reader.example.json']) {
    assert.ok(inputs.includes(input), input);
  }

  const specs = [w, a, standard, { edition: 'standard', role: 'access' }];
  const roots = archives.map((archive, index) => {
    const spec = specs[index];
    const root = join(base, spec.edition + ' ' + spec.role);
    mkdirSync(root);
    execFileSync(join(system32, 'tar.exe'), ['-xf', archive, '-C', root]);
    const metadata = meta(root, spec.role);
    assert.deepEqual(metadata, release(spec, 'archive', source));
    assert.equal(releaseDirectory(metadata), releaseDirectory(source));
    assert.equal(metadata.version, JSON.parse(readFileSync('package.json', 'utf8')).version);
    checkProduct(root, spec, metadata);
    return root;
  });
  rmSync(archiveDir, { recursive: true });
  const [workspace, access, publicWorkspace, publicAccess] = roots;
  for (const [generic, enterprise] of [[publicWorkspace, workspace], [publicAccess, access]]) {
    for (const file of ['kit/api/access.mjs', 'kit/rules/catalog.json', 'kit/knowledge/judgment/decide.mjs']) {
      assert.deepEqual(readFileSync(join(generic, file)), readFileSync(join(enterprise, file)), file);
    }
    assert.equal(existsSync(join(generic, 'kit/enterprise')), false);
  }
  assert.equal(kb(publicWorkspace, ['doctor', '--json']).result, 'not_initialized');
  assert.equal(read(publicAccess, readRequest, 5).status, 'unsupported');
  const doctor = kb(workspace, ['doctor', '--json']);
  assert.equal(doctor.result, 'not_initialized');
  assert.equal(doctor.enterprise.reading.status, 'missing');
  assert.equal(doctor.enterprise.publication, 'unavailable');
  assert.equal(kb(workspace, ['publish', '--target', 'desk', '--preview'], undefined, 5).result, 'unavailable');

  const config = join(base, 'approved configuration');
  mkdirSync(config);
  const readingRoot = { KB_ENTERPRISE_READING_ROOT: config };
  const binding = join(config, 'kb.reading.json');
  writeFileSync(binding, '{"format":2,"cursorKey":"invalid","targets":[]}');
  assert.equal(kb(workspace, ['doctor'], undefined, 0, readingRoot).enterprise.reading.status, 'invalid');
  assert.equal(read(access, readRequest, 5, readingRoot).status, 'unavailable');
  assert.equal(kb(workspace, ['ask', '--request-file', '-'], readRequest, 5).status, 'unavailable');
  assert.equal(kb(workspace, ['ask', '--knowledge', cwd, '--ref', 'refs/heads/main', '--question-file', '-'],
    'What is the rule?', 3).result, 'out_of_scope');

  const sourceDir = join(base, 'input');
  mkdirSync(sourceDir);
  writeFileSync(join(sourceDir, 'instructions.md'), '# Desk procedure\nCheck the inventory before issuing equipment.\n');
  const register = { format: 1, sources: [{ id: 'instructions', kind: 'directory', root: '../input' }] };
  assert.equal(kb(workspace, ['init', '--config-file', '-'], register).result, 'preview');
  assert.equal(existsSync(join(workspace, 'kb.workspace.json')), false);
  assert.equal(kb(workspace, ['init', '--config-file', '-', '--apply'], register).result, 'applied');
  const build = kb(workspace, ['build', '--source', 'instructions', '--goal-file', '-'], 'How is equipment issued?');
  assert.ok(build.task);
  assert.equal(kb(workspace, ['resume', build.task]).task, build.task);

  const formal = join(base, 'formal');
  const hooks = join(base, 'empty hooks');
  mkdirSync(formal);
  mkdirSync(hooks);
  const git = (...args) => execFileSync('git', [
    '-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=M1 Fixture', '-c', 'user.email=m1@example.invalid', ...args,
  ], { cwd: formal, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  mkdirSync(join(formal, 'kb'));
  writeFileSync(join(formal, 'kb', 'check.md'), '---\nid: capability.desk\ntype: Capability\nname: Equipment desk\n---\n');
  git('add', '--', 'kb');
  git('commit', '-qm', 'Accept desk procedure');
  const output = join(config, 'view.sqlite');
  const indexed = invoke(workspace, 'kit/cli/kb-index.cmd', [], {
    root: formal, ref: 'refs/heads/main', target: 'desk', audience: 'staff', output,
  }, 0, { PATH: process.env.Path ?? process.env.PATH });
  assert.equal(indexed.status, 'ok');
  const view = { format: 2, cursorKey: randomBytes(32).toString('hex'),
    targets: [{ id: 'desk', audience: 'staff', current: indexed.snapshot,
      snapshots: [{ snapshot: indexed.snapshot, path: 'view.sqlite', knownAt: indexed.knownAt }] }] };
  writeFileSync(binding, JSON.stringify(view));
  for (const dir of [formal, sourceDir]) renameSync(dir, dir + '-detached');
  writeFileSync(join(access, 'kb.reading.json'), JSON.stringify({
    ...view, targets: [{ ...view.targets[0], snapshots: [{ ...view.targets[0].snapshots[0], path: output }] }],
  }));
  try {
    assert.equal(read(access, readRequest, 5).status, 'unavailable');
  } finally {
    rmSync(join(access, 'kb.reading.json'));
  }

  const opened = read(access, readRequest, 0, readingRoot);
  assert.equal(opened.status, 'ok');
  assert.equal(opened.snapshot, indexed.snapshot);
  assert.equal(read(access, readRequest, 5, { ...readingRoot, NODE_OPTIONS: '--no-experimental-sqlite' }).status, 'unavailable');
  assert.deepEqual(kb(workspace, ['ask', '--request-file', '-'], readRequest, 0, readingRoot), opened);
  const lookup = { providerV: 2, requestId: 'resolved', target: 'desk', snapshot: opened.snapshot, op: 'resolve', refs: ['capability.desk'] };
  assert.equal(read(access, lookup, 0, readingRoot).items[0].name, 'Equipment desk');
  assert.equal(read(access, { ...readRequest, target: 'other-audience' }, 3, readingRoot).status, 'denied');
  assert.equal(read(access, { ...readRequest, requestedSnapshot: 'other-version' }, 4, readingRoot).status, 'version_mismatch');
  assert.equal(read(access, { ...readRequest, reader: 'choose-myself' }, 2, readingRoot).status, 'invalid_request');
  assert.equal(read(access, { v: 1, requestId: 'old', target: 'desk', op: 'list' }, 5, readingRoot).status, 'unavailable');

  const { assembleEnterpriseAccess } = await import(pathToFileURL(join(access, 'kit/api/enterprise-access.mjs')).href);
  const { installationV2, installationDomain } = await import(pathToFileURL(join(access, 'kit/api/access.mjs')).href);
  const run = assembleEnterpriseAccess({ providerV2: installationV2(config), providerDomain: installationDomain(config) });
  assert.deepEqual(run(lookup), read(access, lookup, 0, readingRoot));
  writeFileSync(binding, JSON.stringify({ ...view, targets: [] }));
  assert.equal(read(access, readRequest, 3, readingRoot).status, 'denied');
  assert.equal(run(lookup).status, 'denied');

  const recorded = meta(access, 'access');
  assert.throws(() => checkProduct(access, a, { ...recorded, role: 'workspace' }), /metadata/);
  const launcher = join(access, 'kb-access.cmd');
  const command = readFileSync(launcher);
  const modified = Buffer.from(command);
  modified[0] ^= 1;
  writeFileSync(launcher, modified);
  try {
    assert.throws(() => checkProduct(access, a, recorded), /Package launcher/);
  } finally {
    writeFileSync(launcher, command);
  }
  const module = join(access, 'kit/api/enterprise-access.mjs');
  const displaced = join(base, 'enterprise-access.displaced');
  renameSync(module, displaced);
  try {
    assert.throws(() => checkProduct(access, a, recorded), /Missing package file: api\/enterprise-access\.mjs/);
  } finally {
    renameSync(displaced, module);
  }
  mkdirSync(join(access, 'kit/enterprise/graph/write'), { recursive: true });
  writeFileSync(join(access, 'kit/enterprise/graph/write/load.mjs'), 'export const load = () => {};\n');
  assert.throws(() => checkProduct(access, a, recorded), /Production file reached the read-only package/);
});
