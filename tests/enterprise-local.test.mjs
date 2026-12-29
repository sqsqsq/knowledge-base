import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { releaseInputs } from '../scripts/release.mjs';
import { consumerLock, installConsumer, verifyConsumer } from '../scripts/enterprise/consumer.mjs';
import { trialLocal } from '../scripts/enterprise/local-trial.mjs';

const checksum = content => createHash('sha256').update(content).digest('hex');

test('Enterprise makes an authorized Git change and an independent, verified suite reads and checks it', { timeout: 220000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'kb-local-'));
  const source = join(root, 'software source');
  const dependencies = join(source, 'node_modules');
  t.after(() => {
    try { unlinkSync(dependencies); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const file of releaseInputs()) {
    const destination = join(source, file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(file, destination);
  }

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' });
  const git = (...args) => execFileSync('git.exe', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + join(root, 'hooks'),
    '-c', 'user.name=Local Fixture', '-c', 'user.email=trial@example.invalid', ...args], { cwd: source, env, encoding: 'utf8' }).trim();
  mkdirSync(join(root, 'hooks'));
  git('init', '-q', '-b', 'main', '--template=' + join(root, 'hooks'));
  git('add', '-A');
  git('commit', '-qm', 'Local test snapshot');
  symlinkSync(resolve('node_modules'), dependencies, 'junction');

  const packageFrom = (...args) => execFileSync(process.execPath, args, { cwd: source, env, encoding: 'utf8' });
  const [workspaceZip, accessZip] = packageFrom('scripts/package-enterprise.mjs').trim().split(/\r?\n/)
    .map(line => JSON.parse(line).archive);
  const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
  const workspace = join(root, 'workspace'), access = join(root, 'suite vendor');
  mkdirSync(workspace);
  execFileSync(tar, ['-xf', workspaceZip, '-C', workspace]);
  const built = JSON.parse(readFileSync(join(workspace, 'kit/version.json'), 'utf8'));
  assert.equal(built.source.commit, git('rev-parse', 'HEAD'));

  function inputFrom(archive, release, candidate = false) {
    const dir = join(root, release.version + (candidate ? '-candidate' : '-approval-fixture'));
    mkdirSync(dir);
    const receipt = join(dir, 'kb-enterprise-release.json');
    // Synthetic approval data for the consumer contract. The product cannot issue a formal receipt.
    const bytes = JSON.stringify({ product: 'kb-enterprise', edition: 'enterprise',
      state: candidate ? 'candidate' : 'released', release: release.version, version: release.version,
      source: { ...release.source, buildCommit: release.source.commit },
      archives: { access: { file: 'kb-enterprise-access.zip', sha256: checksum(readFileSync(archive)) } },
      candidateSha256: 'a'.repeat(64),
    });
    writeFileSync(receipt, bytes);
    return { archive, receipt, trustedSha256: checksum(bytes) };
  }

  const input = inputFrom(accessZip, built);
  const candidate = inputFrom(accessZip, built, true);
  assert.throws(() => consumerLock(candidate), /approved Enterprise access/);
  assert.throws(() => consumerLock({ ...input, trustedSha256: '0'.repeat(64) }), /trusted record/);
  const lock = consumerLock(input);
  const serialized = JSON.stringify(lock, null, 2);
  assert.ok(!serialized.includes(root));
  const lockfile = join(root, 'consumer.json');
  writeFileSync(lockfile, serialized);
  const locked = JSON.parse(readFileSync(lockfile, 'utf8'));
  installConsumer(input, locked, access);
  assert.deepEqual(verifyConsumer(input, locked, access), lock);

  const observation = await trialLocal({ workspace, access, runDir: root });
  assert.deepEqual([observation.mode, observation.status, observation.scope], ['local', 'ok', 'synthetic']);
  assert.ok(!Object.hasOwn(observation, 'paths'));
  const readback = observation.observations.find(row => row.kind === 'standalone_sqlite_readback');
  assert.deepEqual(readback.snapshots, [observation.snapshot.first, observation.snapshot.latest]);
  assert.deepEqual([readback.invalidSnapshot, readback.unauthorizedTarget], ['version_mismatch', 'denied']);
  assert.notEqual(readback.outcomes[0], readback.outcomes[1]);
  assert.equal(readback.unresolved, '标记不清');
  assert.deepEqual(readback.deskBefore, readback.deskAfter);
  assert.notEqual(observation.knowledge.first.revision, observation.knowledge.latest.revision);
  assert.equal(observation.handoff.product.corrected, true);
  assert.equal(observation.handoff.design.corrected, true);
  const occupied = await trialLocal({ workspace, access, runDir: root });
  assert.equal(occupied.status, 'unavailable');
  assert.match(occupied.reason, /fresh unpacked workspace/);

  // Change a producer command only, then rebuild an actual newer access kit from its own clean source.
  const nextVersion = built.version + '-producer-fix';
  for (const name of ['package.json', 'package-lock.json']) {
    const file = join(source, name);
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    manifest.version = nextVersion;
    if (manifest.packages) manifest.packages[''].version = nextVersion;
    writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  }
  const producer = 'src/enterprise/workspace/git-review-command.mts';
  const command = join(source, producer);
  const original = readFileSync(command, 'utf8');
  const changed = original.replace('Git review arguments', 'Git review request arguments');
  assert.notEqual(changed, original);
  writeFileSync(command, changed);
  mkdirSync(join(source, 'site'));
  writeFileSync(join(source, 'site', 'workspace.mjs'), [
    '/** @type {import("../src/ports/source.mjs").SourceProvider} */',
    'const sourceProvider = { sourceV: 1, version: "trial-site",',
    '  open: ({ id }) => id === "site-catalog"',
    '    ? { status: "ok", pin: { revision: "trial-revision", scope: "trial-scope" } }',
    '    : { status: "denied" },',
    '  list: () => ({ status: "denied" }), read: () => ({ status: "denied" }), diff: () => ({ status: "denied" }),',
    '};',
    'export default function configure() { return { sourceProvider }; }',
    '',
  ].join('\n'));
  git('add', '--', producer, 'package.json', 'package-lock.json', 'site/workspace.mjs');
  git('commit', '-qm', 'Producer-only help change');
  const nextCommit = git('rev-parse', 'HEAD');
  const versioned = JSON.parse(packageFrom('--input-type=module', '-e',
    "import { releaseSource } from './scripts/release.mjs'; console.log(JSON.stringify(releaseSource()));"));
  assert.equal(versioned.source.commit, nextCommit);
  const [nextWorkspaceZip, nextZip] = packageFrom('--input-type=module', '-e',
    "import { packageEnterprise } from './scripts/package-enterprise.mjs'; import { report } from './scripts/release.mjs'; " +
    "for (const file of packageEnterprise(undefined, undefined, { internalSite: true })) report(file);").trim().split(/\r?\n/)
    .map(line => JSON.parse(line).archive);
  const nextInput = inputFrom(nextZip, versioned);
  assert.throws(() => verifyConsumer(nextInput, locked), /differs from consumer.json/);
  const nextReader = join(root, 'new reader');
  installConsumer(nextInput, consumerLock(nextInput), nextReader);
  const files = directory => readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(row => row.isFile() && row.name !== 'release.json').map(row => ({
      path: join(row.parentPath, row.name).slice(directory.length),
      hash: checksum(readFileSync(join(row.parentPath, row.name))),
    })).sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(files(access), files(nextReader));

  // The original locked installation can open an authorized SQLite snapshot sealed by the new producer.
  const producerRoot = join(root, 'new producer');
  const configRoot = join(root, 'new approved configuration');
  mkdirSync(producerRoot);
  mkdirSync(configRoot);
  execFileSync(tar, ['-xf', nextWorkspaceZip, '-C', producerRoot]);
  const indexed = JSON.parse(execFileSync(process.execPath, [join(producerRoot, 'kit/cli/kb-index.mjs')], {
    cwd: root, env, encoding: 'utf8', input: JSON.stringify({
      root: join(root, 'local-journey/offline-K'), ref: observation.knowledge.latest.ref,
      namespace: 'parcel-lab', target: 'parcel-desk', audience: 'desk-staff', output: join(configRoot, 'new-view.sqlite'),
    }),
  }));
  assert.equal(indexed.revision, observation.knowledge.latest.revision);
  assert.notEqual(indexed.snapshot, observation.snapshot.latest);
  writeFileSync(join(configRoot, 'kb.reading.json'), JSON.stringify({
    format: 2, cursorKey: randomBytes(32).toString('hex'),
    targets: [{ id: 'parcel-desk', audience: 'desk-staff', current: indexed.snapshot,
      snapshots: [{ snapshot: indexed.snapshot, knownAt: indexed.knownAt, path: indexed.output }] }],
  }));
  const producerCli = (args, input) => JSON.parse(execFileSync(process.execPath,
    [join(producerRoot, 'kit/enterprise/workspace/entry.mjs'), producerRoot, ...args], {
      cwd: configRoot, env: { ...env, KB_ENTERPRISE_READING_ROOT: configRoot },
      encoding: 'utf8', input: input && JSON.stringify(input),
    }));
  assert.match(producerCli(['git-review', '--help']).usage, /^kb\.cmd git-review /);
  assert.equal(producerCli(['init', '--config-file', '-', '--apply'],
    { format: 1, sources: [{ id: 'site-catalog', kind: 'managed' }] }).result, 'applied');
  const doctor = producerCli(['doctor']);
  assert.deepEqual(doctor.sources, [{ id: 'site-catalog', kind: 'managed', status: 'readable' }]);
  assert.equal(doctor.enterprise.reading.mode, 'sqlite');
  const siteReading = producerCli(['ask', '--request-file', '-'], {
    providerV: 2, target: 'parcel-desk', requestId: 'site-producer-reading', op: 'open', purpose: 'Review authorized knowledge',
  });
  assert.equal(siteReading.status, 'ok');
  assert.equal(siteReading.snapshot, indexed.snapshot);
  const oldReaderReply = JSON.parse(execFileSync(process.execPath, [join(access, 'kit/enterprise/access/entry.mjs')], {
    cwd: configRoot, env: { ...env, KB_ENTERPRISE_READING_ROOT: configRoot },
    input: JSON.stringify({ providerV: 2, target: 'parcel-desk', requestId: 'old-reader-new-producer',
      op: 'open', purpose: 'Review the newly sealed accepted revision' }), encoding: 'utf8',
  }));
  assert.equal(oldReaderReply.status, 'ok');
  assert.equal(oldReaderReply.snapshot, indexed.snapshot);
  assert.deepEqual(verifyConsumer(input, locked, access), lock);

  const embedded = join(access, 'kit/api/enterprise-access.mjs');
  const corrupted = Buffer.from(readFileSync(embedded));
  corrupted[0] ^= 1;
  writeFileSync(embedded, corrupted);
  assert.throws(() => verifyConsumer(input, locked, access), /Embedded read-only files differ/);
});
