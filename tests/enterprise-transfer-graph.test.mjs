import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { archiveName, candidateName, metadataName, roles } from '../scripts/transfer/build.mjs';
import { digest, readJson, tempAt, writeJson, zipFiles } from '../scripts/transfer/fs.mjs';
import { graphCommand } from '../scripts/transfer/graph.mjs';

test('graph transport retries a health failure and requires the original state after a write', () =>
  tempAt(tmpdir(), async root => {
    const local = join(root, 'local');
    const trial = join(root, 'trial');
    const directory = join(root, 'candidate');
    for (const path of [local, trial, directory]) mkdirSync(path);
    const source = { commit: 'a'.repeat(40), fingerprint: 'b'.repeat(64) };
    const version = '1.0.0';
    const selection = { directory, manifest: { version, source: { buildCommit: source.commit, fingerprint: source.fingerprint },
      archives: {} } };
    for (const role of roles) {
      const kit = join(root, role);
      mkdirSync(join(kit, 'kit'), { recursive: true });
      const launcher = role === 'workspace' ? 'kb.cmd' : 'kb-access.cmd';
      writeFileSync(join(kit, launcher), '@echo off\r\n');
      const metadata = { edition: 'enterprise', role, version, distribution: 'archive', source };
      writeJson(join(kit, metadataName(role)), metadata);
      const file = archiveName(role);
      zipFiles(kit, [launcher, metadataName(role)], join(directory, file), root);
      selection.manifest.archives[role] = { file, sha256: digest(join(directory, file)), metadata };
    }
    writeJson(join(directory, candidateName), selection.manifest);

    // Model only the P4 run-directory contract here. The HTTP integration tests exercise the actual publication engine.
    writeFileSync(join(trial, 'graph-trial.mjs'), [
      "import assert from 'node:assert/strict';",
      "import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "const control = new URL('../local/engine-phase', import.meta.url);",
      "const calls = new URL('../local/engine-calls', import.meta.url);",
      "export async function trialGraph({ runDir }) {",
      "  const phase = readFileSync(control, 'utf8');",
      "  appendFileSync(calls, phase + '\\n');",
      "  if (phase === 'offline') throw Object.assign(new Error('unavailable'), { status: 'unavailable',",
      "    diagnostic: { operation: 'health', reason: 'http', httpStatus: 503 } });",
      "  const dir = join(runDir, 'graph-trial');",
      "  const state = join(dir, 'trial-run.json');",
      "  if (phase === 'lost') {",
      "    mkdirSync(dir);",
      "    writeFileSync(state, 'original-snapshot');",
      "    return { status: 'ok', state: 'limited', reason: 'activation_unverified' };",
      "  }",
      "  assert.equal(readFileSync(state, 'utf8'), 'original-snapshot');",
      "  return { status: 'ok', state: 'verified', snapshot: 'original-snapshot' };",
      "}",
    ].join('\n'));
    const expiry = new Date(Date.now() + 300_000).toISOString();
    const configure = target => writeJson(join(local, 'trial.json'), { graph: { format: 1, expiresAt: expiry,
      exclusive: true, emptyTarget: true, connection: { baseUrl: 'http://127.0.0.1', mode: 'isolated-trial',
        trial: { target, audience: 'operators', approval: 'test-grant' } } } });
    const setPhase = phase => writeFileSync(join(local, 'engine-phase'), phase);
    const invoke = () => graphCommand(root, selection, 'trial', true);

    configure('first');
    setPhase('offline');
    const offline = await invoke();
    assert.equal(offline.result, 'unavailable');
    assert.equal(readJson(offline.attemptReceipt).beforeInitialization, true);
    assert.equal(existsSync(join(dirname(offline.receipt), 'graph-trial')), false);
    setPhase('lost');
    const failed = await invoke();
    assert.equal(failed.result, 'limited');
    assert.equal(readJson(failed.attemptReceipt).beforeInitialization, undefined);
    assert.equal(failed.receipt, offline.receipt);
    const original = join(dirname(failed.receipt), 'graph-trial');
    const retained = original + '-retained';
    renameSync(original, retained);
    const missingPending = await invoke();
    assert.equal(missingPending.result, 'limited');
    assert.match(missingPending.reason, /no recoverable trial state/);
    assert.equal(existsSync(original), false);
    renameSync(retained, original);
    setPhase('resume');
    const recovered = await invoke();
    assert.equal(recovered.result, 'graph_trial_verified');
    assert.equal(recovered.snapshot, 'original-snapshot');
    assert.equal(recovered.receipt, failed.receipt);
    assert.equal(readJson(offline.attemptReceipt).diagnostic.httpStatus, 503);
    assert.equal(readJson(failed.attemptReceipt).reason, 'activation_unverified');
    assert.equal(readJson(recovered.attemptReceipt).result, 'graph_trial_verified');
    assert.equal(readJson(recovered.receipt).snapshot, 'original-snapshot');
    renameSync(original, retained);
    setPhase('lost');
    const missingCompleted = await invoke();
    assert.equal(missingCompleted.result, 'limited');
    assert.match(missingCompleted.reason, /no recoverable trial state/);
    assert.equal(existsSync(original), false);
    assert.equal(readJson(recovered.receipt).result, 'graph_trial_verified');

    configure('incomplete');
    setPhase('offline');
    const incomplete = await invoke();
    mkdirSync(join(dirname(incomplete.receipt), 'graph-trial'));
    const blocked = await invoke();
    assert.equal(blocked.result, 'limited');
    assert.match(blocked.reason, /no recoverable trial state/);

    configure('unfinished-attempt');
    const unfinished = await invoke();
    mkdirSync(join(dirname(unfinished.attemptReceipt), '..', 'attempt-interrupted'));
    const unknown = await invoke();
    assert.equal(unknown.result, 'limited');
    assert.match(unknown.reason, /no recoverable trial state/);
    assert.deepEqual(readFileSync(join(local, 'engine-calls'), 'utf8').trim().split('\n'),
      ['offline', 'lost', 'resume', 'offline', 'offline']);
  }));
