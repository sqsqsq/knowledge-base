import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { buildProduct } from '../scripts/build.mjs';
import { openGraphTrial } from '../scripts/enterprise/graph-trial.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-graph-recovery-'));
const workspace = join(root, 'workspace-kit'), access = join(root, 'access-kit');
buildProduct(workspace, { edition: 'enterprise', role: 'workspace' });
buildProduct(access, { edition: 'enterprise', role: 'access' });
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

async function setup(t) {
  const runDir = mkdtempSync(join(root, 'trial-'));
  const received = join(runDir, 'service');
  mkdirSync(received);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/v314/graph-http-server.mjs', import.meta.url)), received],
    { cwd: runDir, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });
  const [ready] = await once(createInterface({ input: child.stdout }), 'line', { signal: AbortSignal.timeout(10000) });
  const configuration = { format: 1, expiresAt: new Date(Date.now() + 600_000).toISOString(), exclusive: true,
    connection: { baseUrl: 'http://127.0.0.1:' + JSON.parse(ready).port, mode: 'isolated-trial',
      trial: { target: 'graph-recovery', audience: 'archive-operators', approval: 'loopback-approval' } } };
  const log = () => {
    const path = join(received, 'requests.ndjson');
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  };
  return { workspace, access, runDir, configuration,
    fault: value => writeFileSync(join(received, 'fault.json'), JSON.stringify(value)),
    writes: () => log().filter(row => row.url === '/api/load'),
    loaded: () => readdirSync(received).filter(file => file.endsWith('.projection.json'))
      .map(file => JSON.parse(readFileSync(join(received, file), 'utf8'))),
  };
}

async function approved(input, addIndependent = false) {
  const trial = await openGraphTrial(input);
  if (addIndependent) {
    const codec = await import(pathToFileURL(join(workspace, 'kit', 'knowledge', 'format.mjs')).href);
    const path = 'kb/isolated.charter.md';
    writeFileSync(join(trial.paths.K, path), codec.renderRecord({
      id: 'isolated.charter', type: 'Capability', name: 'Independent charter', evidence: [],
    }));
    const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=' + trial.paths.hooks, '-c', 'core.autocrlf=false',
      '-c', 'user.name=Graph Trial Reviewer', '-c', 'user.email=trial@example.invalid', ...args], { cwd: trial.paths.K });
    git('add', '--', path);
    git('commit', '-qm', 'An independent approved archive page');
  }
  const prepared = trial.prepare();
  const revision = trial.merge(prepared);
  return { trial, request: { task: prepared.task, preparation: prepared.preparation, revision } };
}

test('complete isolated readback need not echo its digest, but changed relations still fail', async t => {
  const input = await setup(t);
  const { trial, request } = await approved(input);
  const sent = trial.command('publish', request);
  input.fault({ noDigest: true, edgeScope: 'wrong application scope' });
  assert.equal(trial.command('verify', { manifest: sent.manifest }).result, 'unverified');
  input.fault({ noDigest: true });
  assert.equal(trial.command('verify', { manifest: sent.manifest }).result, 'verified');
  const promoted = trial.command('activate', { manifest: sent.manifest, group: sent.groups[0].group });
  assert.equal(promoted.result, 'active');
  assert.equal(input.writes().length, 2);
});

test('configured but unavailable retention evidence refuses a new load and allows reconciliation', async t => {
  const input = await setup(t);
  const { trial, request } = await approved(input);
  const sent = trial.command('publish', request);
  const verify = (retained = () => undefined) => {
    const graph = trial.create({ retained });
    try { return graph.verify({ manifest: sent.manifest }); } finally { graph.close(); }
  };
  const result = verify();
  assert.equal(input.writes().length, 0);
  assert.equal(result.graphLimits[0].issues[0].code, 'E_RETENTION');
  assert.equal(trial.command('verify', { manifest: sent.manifest }).result, 'verified');
  assert.equal(input.writes().length, 1);
  assert.equal(verify().result, 'verified');
  assert.equal(verify(() => { throw new Error('Retention inventory cannot be opened'); }).result, 'verified');
  assert.equal(input.writes().length, 1);
});

test('a widened intent verifies both groups without resending a reused batch', async t => {
  const input = await setup(t);
  const { trial, request } = await approved(input, true);
  const one = trial.command('publish', { ...request, items: [trial.records.first] });
  assert.equal(one.groups.length, 1);
  const batch = one.groups[0].batch;
  const both = trial.command('publish', request);
  assert.notEqual(both.manifest, one.manifest);
  assert.equal(both.groups.length, 2);
  assert.ok(both.groups.some(item => item.batch === batch));
  const db = new DatabaseSync(join(trial.paths.delivery, 'received.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS total FROM delivery').get().total, 2); }
  finally { db.close(); }
  const check = trial.command('verify', { manifest: both.manifest });
  assert.equal(check.result, 'verified', JSON.stringify(check));
  assert.ok(check.groups.every(item => item.checked));
});

test('an activated candidate still verifies by its original manifest and revision', async t => {
  const input = await setup(t);
  const { trial, request } = await approved(input);
  const sent = trial.command('publish', request);
  const selection = { manifest: sent.manifest };
  assert.equal(trial.command('verify', selection).result, 'verified');
  const promoted = trial.command('activate', { ...selection, group: sent.groups[0].group });
  assert.equal(trial.command('verify', { revision: request.revision }).result, 'visible');
  const byManifest = trial.command('verify', selection);
  assert.equal(byManifest.result, 'verified', JSON.stringify(byManifest));
  assert.equal(byManifest.groups[0].observation.projectionSnapshot, promoted.snapshot);
  input.fault({ edgeScope: 'wrong application scope' });
  assert.equal(trial.command('verify', selection).result, 'unverified');
  assert.equal(trial.command('verify', { revision: request.revision }).result, 'unverified');
});

test('trial resumes a lost formal load across processes without another load', async t => {
  const input = await setup(t);
  const local = join(input.runDir, 'graph-trial.mjs');
  cpSync(fileURLToPath(new URL('../scripts/enterprise/graph-trial.mjs', import.meta.url)), local);
  const invoke = (write, configuration = input.configuration, readerKit = input.access) => {
    const { stdout, stderr, status, error } = spawnSync(process.execPath, ['--input-type=module', '-e', [
      'import { trialGraph } from ' + JSON.stringify(pathToFileURL(local).href) + ';',
      'try { console.log(JSON.stringify(await trialGraph(' + JSON.stringify({ workspace, access: readerKit, runDir: input.runDir, configuration, allowTrialWrite: write }) + '))); }',
      'catch (error) { console.log(JSON.stringify({ state: "error", message: error.message })); }',
    ].join('\n')], { cwd: input.runDir, encoding: 'utf8', timeout: 90_000 });
    assert.ifError(error);
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout.trim());
  };
  input.fault({ path: '/api/load', formalOnly: true, lost: true });
  const first = invoke(true);
  assert.equal(input.writes().length, 2);
  const official = input.loaded().find(row => !row.view.snapshot.startsWith('candidate-')).view.snapshot;
  input.fault({});
  const recovered = invoke(true);
  assert.equal(recovered.state, 'verified', JSON.stringify(recovered));
  assert.equal(recovered.snapshot, official);
  assert.equal(recovered.candidate, first.candidate);
  assert.equal(first.state, 'limited');
  assert.deepEqual(recovered.observed, { relations: 3, status: 'ok' });
  assert.equal(input.writes().length, 2);
  assert.equal(invoke(true).snapshot, official);
  assert.equal(input.writes().length, 2);
  assert.equal(invoke(false).state, 'preview');
  assert.equal(input.writes().length, 2);
  const changed = { ...input.configuration,
    connection: { ...input.configuration.connection, trial: { ...input.configuration.connection.trial, approval: 'other-approval' } } };
  assert.equal(invoke(true, changed).state, 'error');
  const another = join(input.runDir, 'changed-access-kit');
  cpSync(input.access, another, { recursive: true });
  const release = join(another, 'release.json');
  writeFileSync(release, readFileSync(release, 'utf8') + '\n');
  assert.equal(invoke(true, input.configuration, another).state, 'error');
  assert.equal(input.writes().length, 2);
});
