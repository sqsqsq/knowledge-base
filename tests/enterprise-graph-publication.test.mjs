import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { packageEnterprise } from '../scripts/package-enterprise.mjs';
import { assembleSite, checkSite, siteInputs } from '../scripts/site-build.mjs';
import { doctorGraph, openGraphTrial, trialGraph } from '../scripts/enterprise/graph-trial.mjs';

function installTrialSite(root, workspace, trial) {
  const reference = process.cwd();
  const stage = join(root, 'site-build');
  mkdirSync(join(stage, 'site'), { recursive: true });
  for (const dir of ['src', 'node_modules']) symlinkSync(join(reference, dir), join(stage, dir), 'junction');
  for (const file of ['tsconfig.json', 'tsconfig.enterprise-workspace.json']) {
    copyFileSync(join(reference, file), join(stage, file));
  }
  const config = {
    receivingRoot: trial.paths.delivery, connection: trial.config.connection, expiresAt: trial.config.expiresAt,
    scope: { target: trial.config.target, audience: trial.config.audience, approval: trial.config.approval,
      namespace: 'archive-trial', semanticVersion: 'kb.reading/1', policy: 'archive-trial-ops' },
  };
  const file = join(stage, 'site/workspace.mjs');
  writeFileSync(file, [
    "import { readFileSync, realpathSync } from 'node:fs';",
    '/** @param {string} root */',
    'export default function configure(root) {',
    '  if (realpathSync(root) !== ' + JSON.stringify(trial.paths.W) + ') return;',
    '  const options = JSON.parse(readFileSync(' + JSON.stringify(join(stage, 'installation.json')) + ', "utf8"));',
    '  return { version: "kb-enterprise-graph-trial/1", graphPublication: { ...options,',
    '    authorize: () => true, authorizeRead: () => true, exclusiveLine: () => true } };',
    '}', '',
  ].join('\n'));
  writeFileSync(join(stage, 'installation.json'), JSON.stringify(config));
  try {
    process.chdir(stage);
    const [input] = siteInputs();
    const site = assembleSite(join(workspace, 'kit'), input, 'tsconfig.enterprise-workspace.json');
    checkSite(join(workspace, 'kit'), 'workspace', site);
  } finally { process.chdir(reference); }
  const launcher = join(trial.paths.W, 'kb.cmd');
  copyFileSync(join(workspace, 'kb.cmd'), launcher);
  symlinkSync(join(workspace, 'kit'), join(trial.paths.W, 'kit'), 'junction');
  return (command, request) => {
    const args = [launcher, ...command, '--request-file', '-'];
    const invocation = '"' + args.map(value => '"' + value + '"').join(' ') + '"';
    const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', invocation], {
      windowsVerbatimArguments: true, encoding: 'utf8', input: JSON.stringify(request),
      env: { ...process.env, KB_NODE_EXE: process.execPath }, timeout: 30_000, cwd: root,
    });
    assert.ifError(result.error);
    return JSON.parse(result.stdout.trim());
  };
}

test('published knowledge reaches the exact reader through an isolated HTTP service and two actual snapshots', async t => {
  const root = mkdtempSync(join(tmpdir(), 'kb-graph-publication-'));
  const receipt = join(root, 'http');
  mkdirSync(receipt);
  let child;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    if (process.env.KB_GRAPH_EVIDENCE) console.log(root);
    else rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const [workspaceZip, accessZip] = packageEnterprise(join(root, 'archives'));
  const workspace = join(root, 'workspace-kit'), access = join(root, 'access-kit');
  for (const [zip, dest] of [[workspaceZip, workspace], [accessZip, access]]) {
    mkdirSync(dest);
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', dest]);
  }
  child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/v314/graph-http-server.mjs', import.meta.url)), receipt],
    { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  const [ready] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
  const target = 'graph-publication-trial', audience = 'archive-operators', approval = 'local-test-approval';
  const configuration = { format: 1, expiresAt: new Date(Date.now() + 600_000).toISOString(), exclusive: true,
    connection: { baseUrl: 'http://127.0.0.1:' + JSON.parse(ready).port, mode: 'isolated-trial',
      trial: { target, audience, approval }, timeoutMs: 800 } };
  const configurationPath = join(root, 'trial.json');
  const traceFile = join(receipt, 'requests.ndjson');
  const healthOnly = { format: 1, connection: { baseUrl: configuration.connection.baseUrl, mode: 'loopback-trial' } };
  writeFileSync(configurationPath, JSON.stringify({ graph: healthOnly }));
  assert.equal((await trialGraph({ workspace, access, runDir: root, configuration: configurationPath,
    allowTrialWrite: true })).state, 'health_only');
  assert.deepEqual(readFileSync(traceFile, 'utf8').trim().split('\n').map(line => JSON.parse(line).url), ['/api/health']);
  await assert.rejects(trialGraph({ workspace, access, runDir: root, allowTrialWrite: true,
    configuration: { ...configuration, audience: 'another-audience' } }), /one approved graph target/);
  await assert.rejects(trialGraph({ workspace, access, runDir: root, allowTrialWrite: true,
    configuration: { ...configuration, expiresAt: '2000-01-01T00:00:00Z' } }), /approved disposable graph/);
  assert.equal(readFileSync(traceFile, 'utf8').trim().split('\n').length, 1);
  writeFileSync(configurationPath, JSON.stringify({ graph: configuration }));
  assert.equal((await doctorGraph({ access, configuration: configurationPath })).health.status, 'ok');
  const previewOnly = await trialGraph({ workspace, access, runDir: root, configuration: configurationPath, allowTrialWrite: false });
  assert.equal(previewOnly.state, 'preview');
  assert.equal(previewOnly.plannedLoads, 2);
  assert.ok(!readFileSync(join(receipt, 'requests.ndjson'), 'utf8').includes('/api/load'));
  const trial = await openGraphTrial({ workspace, access, runDir: root, configuration });
  const first = trial.prepare();
  const ask = { task: first.task, preparation: first.preparation };
  const installed = installTrialSite(root, workspace, trial);
  assert.equal(installed(['graph-publish', 'doctor'], {}).result, 'ok');
  assert.equal(installed(['graph-publish', 'doctor'], { target: 'unapproved' }).result, 'invalid_arguments');
  assert.equal(installed(['graph-publish', 'preview'], ask).result, 'stale_input');
  assert.throws(() => trial.command('publish', ask), { result: 'stale_input' });
  const revision = trial.merge(first);
  trial.approve(first, 'pending');
  assert.throws(() => trial.command('publish', ask), { result: 'stale_input' });
  trial.approve(first, 'approved');
  const onSite = installed(['git-review', first.task], { format: 'kb.git-review/1', action: 'reconcile',
    preparation: first.preparation, revision });
  assert.equal(onSite.result, 'adopted');
  assert.equal(installed(['graph-publish', 'preview'], ask).result, 'preview');
  const preview = trial.command('preview', ask);
  assert.equal(preview.result, 'preview');
  const sent = trial.command('publish', { ...ask, revision });
  assert.equal(sent.result, 'recorded');
  assert.equal(sent.groups.length, 1);
  const { group, status, batch } = sent.groups[0];
  assert.equal(status, 'accepted', JSON.stringify(sent));
  const fault = value => writeFileSync(join(receipt, 'fault.json'), JSON.stringify(value));
  const posted = () => readFileSync(join(receipt, 'requests.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
  const loads = () => posted().filter(row => row.url === '/api/load');
  const loaded = () => readdirSync(receipt).filter(file => file.endsWith('.projection.json'))
    .map(file => ({ path: join(receipt, file), projection: JSON.parse(readFileSync(join(receipt, file), 'utf8')) }));

  // T07/T09. An accepted receipt cannot hide a missing actually received fragment.
  const db = new DatabaseSync(join(trial.paths.delivery, 'received.sqlite'));
  const shard = db.prepare('SELECT * FROM fragment WHERE batch=? AND parts>1 LIMIT 1').get(batch);
  assert.ok(shard);
  db.prepare('DELETE FROM fragment WHERE batch=? AND object=? AND ordinal=?').run(batch, shard.object, shard.ordinal);
  assert.equal(trial.command('verify', { manifest: sent.manifest }).result, 'unverified');
  assert.equal(loads().length, 0);
  db.prepare('INSERT INTO fragment VALUES(?,?,?,?,?,?,?)')
    .run(shard.batch, shard.object, shard.revision, shard.digest, shard.parts, shard.ordinal, shard.content);
  db.close();

  fault({ edgeScope: 'wrong application scope' });
  const wrong = trial.command('verify', { manifest: sent.manifest });
  assert.equal(wrong.result, 'unverified', JSON.stringify(wrong));
  assert.equal(loads().length, 1);
  fault({});
  const verified = trial.command('verify', { manifest: sent.manifest });
  assert.equal(verified.result, 'verified', JSON.stringify(verified));
  const snapshot = verified.groups[0].observation.projectionSnapshot;
  const candidate = loaded().find(row => row.projection.view.snapshot === snapshot);
  assert.ok(candidate);
  let g = trial.create();
  try { assert.equal(g.bind(trial.principal), undefined); } finally { g.close(); }

  renameSync(candidate.path, candidate.path + '.hidden');
  assert.throws(() => trial.command('activate', { manifest: sent.manifest, group }), { result: 'stale_input' });
  assert.equal(loads().length, 1);
  renameSync(candidate.path + '.hidden', candidate.path);

  // Formal load writes real bytes but loses its response. Recovery must inspect and reconcile the same UUID.
  fault({ path: '/api/load', formalOnly: true, lost: true });
  assert.throws(() => trial.command('activate', { manifest: sent.manifest, group }), { result: 'stale_input' });
  assert.equal(loads().length, 2);
  const unknown = loaded().find(row => row.projection.view.snapshot !== snapshot);
  assert.ok(unknown);
  g = trial.create();
  try { assert.equal(g.bind(trial.principal), undefined); } finally { g.close(); }
  fault({});
  const active = trial.command('activate', { manifest: sent.manifest, group });
  assert.equal(active.result, 'active');
  assert.equal(active.snapshot, unknown.projection.view.snapshot);
  assert.equal(loads().length, 2);

  g = trial.create();
  try {
    assert.equal(g.bind({ ...trial.principal, reader: '' }), undefined);
    trial.install(g.bind(trial.principal));
  } finally { g.close(); }
  const neighbors = snapshot => trial.read({ op: 'neighbors', snapshot, roots: [trial.records.control], relation: 'uses', direction: 'in' });
  const actual = neighbors(active.snapshot);
  assert.equal(actual.status, 'ok', JSON.stringify(actual));
  assert.equal(actual.items.length, 3);
  assert.equal(neighbors(snapshot).status, 'version_mismatch');
  const count = posted().length;
  assert.ok(['unavailable', 'denied'].includes(trial.read({ op: 'open', target: 'unapproved', purpose: 'trial' }).status));
  assert.equal(posted().length, count);

  const next = trial.prepare();
  const revision2 = trial.merge(next, [trial.records.retired]);
  const second = trial.command('publish', { task: next.task, preparation: next.preparation, revision: revision2 });
  assert.equal(second.result, 'recorded');
  // The lost load acknowledgement invalidated retention evidence. Only the test service can supply it again.
  const missingInventory = trial.command('verify', { manifest: second.manifest });
  assert.equal(missingInventory.result, 'unverified');
  assert.equal(missingInventory.graphLimits[0].issues[0].code, 'E_RETENTION');
  assert.equal(loads().length, 2);
  const inventory = () => loaded().map(row => row.projection.view.snapshot);
  const withoutActive = trial.create({ retained: () => inventory().filter(snapshot => snapshot !== active.snapshot) });
  try {
    const held = withoutActive.verify({ manifest: second.manifest });
    assert.equal(held.result, 'unverified');
    assert.equal(held.graphLimits[0].issues[0].code, 'E_RETENTION');
    assert.equal(loads().length, 2);
  } finally { withoutActive.close(); }
  g = trial.create({ retained: inventory });
  try {
    const verified = g.verify({ manifest: second.manifest });
    assert.equal(verified.result, 'verified', JSON.stringify(verified));
    const observed = loaded().find(row => row.projection.view.snapshot === verified.groups[0].observation.projectionSnapshot);
    assert.ok(observed);
    assert.deepEqual(observed.projection.view.revisions.slice().sort(), [revision, revision2].sort());
    assert.ok(!observed.projection.events.some(event => event.kind === 'member' && event.value.member.id === trial.records.retired));
    const { projectionDifference, applyProjectionDifference } = await import(pathToFileURL(
      join(workspace, 'kit/api/workspace.mjs')).href);
    const delta = projectionDifference(unknown.projection, observed.projection);
    assert.deepEqual(applyProjectionDifference(unknown.projection, delta), observed.projection);
    assert.equal(neighbors(observed.projection.view.snapshot).status, 'version_mismatch');
    assert.equal(loads().length, 3);
    assert.throws(() => g.activate(second.manifest, second.groups[0].group),
      error => error.result === 'stale_input' && /E_RETENTION/.test(error.message));
    assert.equal(loads().length, 3);
    const stillActive = g.bind(trial.principal);
    assert.equal(stillActive?.current, active.snapshot);
    g.withdraw([trial.records.retired]);
    trial.install(g.bind(trial.principal));
    assert.ok(!neighbors(active.snapshot).items.some(edge => edge.from === trial.records.retired));
    trial.authorize(false);
    assert.equal(g.bind(trial.principal), undefined);
  } finally { g.close(); }
});
