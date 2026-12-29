import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace, compile } from '../scripts/build.mjs';
import { declared, direct, frame, guidance, installationFixture, redirected, runtime } from './fixtures/convention-installation.mjs';

const temp = mkdtempSync(join(process.env.KB_CONVENTION_TEST_TMP ?? tmpdir(), 'kb-convention-installation-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const workspace = join(temp, 'workspace');
buildWorkspace(workspace);
const load = file => import(pathToFileURL(join(workspace, 'kit', file + '.mjs')));
const api = {
  ...await load('api/convention-installation'),
  ...await load('api/convention-collaboration'),
  ...await load('api/conventions'),
  ...await load('knowledge/convention-collaboration/compose'),
};
const assemble = host => api.assembleConventionInstallation(host.port, host.collaboration, host.evaluator);
const actual = (use, lane, output) => api.recognizeConventions(use.binding, frame(lane, use.pin))
  .groups.find(group => group.identity.output === output);

function scenario(context) {
  const path = join(temp, context.name + '.sqlite');
  const host = installationFixture(path, api);
  context.after(host.db.close);
  return { host, path, installation: assemble(host) };
}

async function activate(host, installation, artifact, rules) {
  await host.stage(artifact, rules);
  host.approve(artifact, { kind: 'activate', artifact });
  assert.equal((await installation.trial(artifact)).receipt.verdict, 'supported');
  const result = await installation.apply(artifact);
  assert.equal(result.status, 'confirmed');
  return result.receipt.after.active;
}

test('the formal workspace API and declarations build with no installation port in the read-only role', () => {
  const access = join(temp, 'access');
  compile(access, { edition: 'standard', role: 'access' });
  for (const entry of ['api', 'ports']) for (const ext of ['mjs', 'd.mts']) {
    const file = join('kit', entry, 'convention-installation.' + ext);
    assert.ok(existsSync(join(workspace, file)));
    assert.ok(!existsSync(join(access, file)));
  }
  assert.ok(existsSync(join(workspace, 'kit/api/managed-workspace.mjs')));
  assert.ok(!existsSync(join(access, 'kit/api/managed-workspace.mjs')));
  assert.throws(() => api.assembleConventionInstallation({ installationV: 2 }, {}, {}), { result: 'invalid_arguments' });
});

test('the installation shadow verifies the exact artifact, independent positive and counterexample', async t => {
  const { host, installation } = scenario(t);
  assert.deepEqual(await installation.select(), { status: 'raw', reason: 'inactive' });
  await assert.rejects(installation.apply('agent-suggested'), { result: 'out_of_scope' });
  const old = await activate(host, installation, 'direct', [declared, direct]);
  assert.equal((await installation.select()).pin, old);
  assert.throws(() => installation.recheck(undefined), { result: 'invalid_arguments' });

  host.usePilotCases();
  await host.stage('incorrect', [declared, redirected('other')]);
  host.approve('incorrect', { kind: 'activate', artifact: 'incorrect' });
  assert.deepEqual(await installation.apply('incorrect'), { status: 'needs_trial' });
  const counterexample = await installation.trial('incorrect');
  assert.equal(counterexample.receipt.verdict, 'counterexample');
  assert.equal(host.report(counterexample.receipt.trial).cases[1].firstDifference, 'effective');
  assert.deepEqual(await installation.apply('incorrect'), { status: 'ineligible' });
  assert.equal((await installation.select()).pin, old);

  await host.stage('correct', [declared, redirected('partner')]);
  host.approve('wrong-scope', { kind: 'activate', artifact: 'correct', scope: 'another-domain' });
  await assert.rejects(installation.trial('wrong-scope'), { result: 'out_of_scope' });
  host.approve('correct', { kind: 'activate', artifact: 'correct' });
  const shadow = await installation.trial('correct');
  assert.equal(shadow.receipt.verdict, 'supported');
  assert.equal(host.report(shadow.receipt.trial).cases[0].checks[0].change, 'preserved');
  assert.deepEqual(Object.keys(shadow.receipt).sort(), ['reference', 'trial', 'verdict']);
  assert.equal((await installation.select()).pin, old);
  const staged = host.db.get('staged:correct');
  host.db.put('staged:correct', { ...staged, composition: { ...staged.composition, rules: [declared, redirected('other')] } });
  assert.deepEqual(await installation.apply('correct'), { status: 'ineligible' });
  host.db.put('staged:correct', staged);
  const activated = await installation.apply('correct');
  assert.equal(activated.status, 'confirmed');
  const current = await installation.select();
  assert.equal(current.pin, activated.receipt.effect.release.id);
  assert.notEqual(current.pin, old);
  assert.equal(actual(current, 'pilot', 'effective').value, 'partner');
  assert.equal(actual(current, 'ordinary', 'effective').value, 'local');
  assert.deepEqual(current.guidance, [guidance]);

  const pinned = await installation.recheck(old);
  assert.equal(pinned.binding.installation, old);
  assert.equal(actual(pinned, 'ordinary', 'effective').value, 'local');
  assert.equal(actual(pinned, 'pilot', 'effective').state, 'outside');
});

test('reopening after an interrupted activation reads back the original receipt and the actual loaded artifact', async t => {
  const { host, installation, path } = scenario(t);
  const old = await activate(host, installation, 'previous', [declared, direct]);
  await host.stage('candidate', [declared, redirected('partner')]);
  host.approve('candidate', { kind: 'activate', artifact: 'candidate' });
  const shadow = await installation.trial('candidate');
  assert.equal(shadow.receipt.verdict, 'supported');
  host.db.put('hold-load', true);
  host.db.put('lose-response', true);
  await assert.rejects(installation.apply('candidate'), /lost response after commit/);
  const reopened = installationFixture(path, api);
  t.after(reopened.db.close);
  const resumed = assemble(reopened);
  const prior = reopened.db.get('receipt:candidate');
  assert.equal(reopened.db.get('observed-load'), old);
  assert.deepEqual(await resumed.apply('candidate'), { status: 'unconfirmed', receipt: prior });
  assert.deepEqual(await resumed.select(), { status: 'raw', reason: 'recheck' });
  assert.deepEqual(await resumed.recheck(prior.after.active), { status: 'raw', reason: 'recheck' });
  reopened.observeLoad(prior.after.active);
  assert.deepEqual(await resumed.apply('candidate'), { status: 'confirmed', receipt: prior });
  assert.deepEqual(reopened.db.get('head'), prior.after);
});

test('offline pins and late approvals are reconciled after rule and guidance restriction', async t => {
  const { host, installation } = scenario(t);
  const old = await activate(host, installation, 'old', [declared, direct]);
  const current = await activate(host, installation, 'new', [declared, redirected('partner')]);
  await host.stage('queued', [declared, redirected('partner')]);
  host.approve('queued', { kind: 'activate', artifact: 'queued' });
  await installation.trial('queued');
  host.db.put('offline', true);
  assert.deepEqual(await installation.recheck(old), { status: 'raw', reason: 'offline' });
  await assert.rejects(installation.apply('queued'), { result: 'unavailable' });

  host.db.put('offline', false);
  host.approve('limit', { kind: 'limit', rules: [api.conventionRevision(declared)], guidance: [api.conventionGuidanceRevision(guidance)] });
  const restricted = await installation.apply('limit');
  assert.equal(restricted.status, 'confirmed');
  assert.equal(restricted.receipt.after.active, current);
  await assert.rejects(installation.apply('queued'), { result: 'stale_input' });
  for (const pin of [old, current]) {
    const use = await installation.recheck(pin);
    assert.equal(use.status, 'limited');
    assert.equal(actual(use, 'ordinary', 'declared'), undefined);
    assert.equal(actual(use, 'ordinary', 'effective').value, 'local');
    assert.deepEqual(use.guidance, []);
  }
  host.approve('fallback', { kind: 'recover', fallback: old });
  assert.deepEqual(await installation.trial('fallback'), { status: 'ineligible' });
  const suspended = await installation.apply('fallback');
  assert.equal(suspended.status, 'confirmed');
  assert.equal(suspended.receipt.effect.kind, 'disable');
  assert.deepEqual(await installation.select(), { status: 'raw', reason: 'inactive' });
  assert.deepEqual(await installation.recheck(old), { status: 'raw', reason: 'recheck' });
  assert.equal((await installation.apply('new')).status, 'historical');
  assert.equal(host.db.get('head').active, null);
});

test('restoration checks compatibility, reads back the fallback and retires the failed R', async t => {
  const { host, installation } = scenario(t);
  const old = await activate(host, installation, 'safe', [declared, direct]);
  const current = await activate(host, installation, 'faulty', [declared, redirected('partner')]);
  host.db.put('runtime', { ...runtime, processing: 'different-processing' });
  assert.deepEqual(await installation.recheck(old), { status: 'raw', reason: 'recheck' });
  host.approve('recover', { kind: 'recover', fallback: old });
  assert.deepEqual(await installation.trial('recover'), { status: 'ineligible' });
  host.db.put('runtime', runtime);
  host.db.put('observed-load', null);
  assert.deepEqual(await installation.select(), { status: 'raw', reason: 'recheck' });
  assert.equal((await installation.trial('recover')).receipt.verdict, 'supported');
  assert.equal((await installation.apply('recover')).status, 'confirmed');
  assert.equal((await installation.select()).pin, old);
  assert.deepEqual(await installation.recheck(current), { status: 'raw', reason: 'recheck' });
  assert.equal((await installation.apply('faulty')).status, 'historical');
  host.approve('activate-retired', { kind: 'activate', artifact: 'faulty' });
  assert.deepEqual(await installation.apply('activate-retired'), { status: 'ineligible' });

  host.db.put('hold-load', true);
  host.approve('stop', { kind: 'disable' });
  const stop = await installation.apply('stop');
  assert.equal(stop.status, 'unconfirmed');
  assert.equal(host.db.get('observed-load'), old);
  assert.deepEqual(await installation.recheck(old), { status: 'raw', reason: 'recheck' });
  host.observeLoad(null);
  assert.deepEqual(await installation.apply('stop'), { status: 'confirmed', receipt: stop.receipt });
});

test('authorization and independent policy changes invalidate earlier switch evidence', async t => {
  const { host, installation } = scenario(t);
  const old = await activate(host, installation, 'original', [declared, direct]);
  await host.stage('next', [declared, redirected('partner')]);
  host.approve('next', { kind: 'activate', artifact: 'next' });
  assert.equal((await installation.trial('next')).receipt.verdict, 'supported');
  host.usePilotCases();
  assert.deepEqual(await installation.apply('next'), { status: 'needs_trial' });
  assert.equal((await installation.trial('next')).receipt.verdict, 'supported');
  const commit = host.port.commit;
  host.port.commit = change => {
    host.db.put('policy', { ...host.db.get('policy'), authorization: 'grant-revoked' });
    return commit(change);
  };
  await assert.rejects(installation.apply('next'), { result: 'stale_input' });
  assert.equal(host.db.get('head').active, old);
  const resumed = assemble(host);
  host.approve('renewed', { kind: 'activate', artifact: 'next' });
  assert.deepEqual(await resumed.apply('renewed'), { status: 'ineligible' });
  host.db.put('policy', { ...host.db.get('policy'), scope: 'narrowed-installation-scope' });
  assert.deepEqual(await resumed.recheck(old), { status: 'raw', reason: 'recheck' });
  await assert.rejects(resumed.apply('original'), { result: 'out_of_scope' });
});
