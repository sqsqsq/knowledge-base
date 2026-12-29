import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { packageEnterprise } from '../scripts/package-enterprise.mjs';
import { graphFixture, graphIDs as id, graphMember, graphPoint, graphRevisions, graphView } from './fixtures/v314/graph-http-projection.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-graph-http-'));
const receipt = join(root, 'received');
const workspace = join(root, 'enterprise-workspace');
const access = join(root, 'enterprise-access');
mkdirSync(receipt);
let server;
after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
});
const archives = packageEnterprise(join(root, 'archives'));
for (const [index, kit] of [workspace, access].entries()) {
  mkdirSync(kit);
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archives[index], '-C', kit]);
}
const load = (kit, name) => import(pathToFileURL(join(kit, 'kit', name + '.mjs')).href);
const { projectAudience } = await load(workspace, 'api/workspace');
const { createGraphWriter, graphPreflight, graphWritingConfiguration, loadGraphTrialWriteConfig } = await load(workspace, 'api/enterprise-workspace');
const { createGraphReader, GraphReadError, assembleEnterpriseAccess, graphReadingPorts } = await load(access, 'api/enterprise-access');
const { projectionFile, eventKey } = await load(workspace, 'shared/projection-events');
const { projectionFileQuery } = await load(workspace, 'shared/projection-query');
const { checkProjection } = await load(workspace, 'publication/projection-readback');

server = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/v314/graph-http-server.mjs', import.meta.url)), receipt],
  { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
const lines = createInterface({ input: server.stdout });
const started = await Promise.race([
  once(lines, 'line', { signal: AbortSignal.timeout(5000) }).then(([line]) => JSON.parse(line)),
  once(server, 'exit').then(([code]) => { throw new Error('Fixture exited during startup: ' + code); }),
]);
const connection = { baseUrl: 'http://127.0.0.1:' + started.port, mode: 'isolated-trial',
  trial: { target: 'graph-trial', audience: 'operators', approval: 'approved-synthetic-fixture' } };
const { m1, m2, negative } = graphFixture(projectAudience);
const receivedLog = join(receipt, 'requests.ndjson');
const faultFile = join(receipt, 'fault.json');
const trace = () => existsSync(receivedLog) ? readFileSync(receivedLog, 'utf8').trimEnd().split('\n').map(JSON.parse) : [];
const fault = value => writeFileSync(faultFile, JSON.stringify(value));
const keys = file => ({ target: file.view.target, audience: file.view.audience, snapshot: file.view.snapshot });
const allowed = key => key.target === connection.trial.target && key.audience === connection.trial.audience;
const diagnostics = [];
const remote = createGraphReader({ connection, authorize: allowed, report: row => diagnostics.push(row) });
const query = (file, select) => remote.query({ ...keys(file), access: { withdrawn: [] }, select });
const trial = { purpose: 'disposable-trial', ...connection.trial, authorizeNew: () => true };
let protectedSnapshots = [];
const writer = createGraphWriter({ connection, scope: { ...trial, protectedSnapshots: line => line.lineage === m1.view.lineage ? protectedSnapshots : [] },
  inspect: key => remote.query({ ...key, access: { withdrawn: [] }, select: { kind: 'inspect' } }),
  report: row => diagnostics.push(row),
});
after(() => { remote.close(); writer.close(); });
before(() => {
  assert.equal(writer.load(m1).status, 'loaded');
  assert.equal(writer.reconcile(m1).status, 'reconciled');
  protectedSnapshots = [m1.view.snapshot];
  assert.equal(writer.load(m2).status, 'loaded');
  assert.equal(writer.reconcile(m2).status, 'reconciled');
});

const ready = (file, query = remote.query, previous) => checkProjection({
  expected: ({ snapshot }) => file.view.snapshot === snapshot ? file : previous?.view.snapshot === snapshot ? previous : undefined, query,
}, { ...keys(file), projectionSnapshot: file.view.snapshot, candidate: 'recorded-candidate',
  group: 'fixture', baseline: previous?.view.snapshot ?? null, revision: graphRevisions.second, members: [], removed: [] }, { withdrawn: [] });
const scope = (files, extras = {}) => ({
  target: m1.view.target, audience: m1.view.audience, tenant: 'trial', reader: 'fixture reader',
  current: files[0].view.snapshot, views: files.map(file => ({ ...file.view, exact: 'verified', search: 'pending',
    commitment: 'independent', projectionDigest: file.digest })), ...extras,
});
function reader(files, extra) {
  const ports = graphReadingPorts({ connection, bind: () => scope(files, extra), cursorKey: Buffer.alloc(32, 9) });
  const send = assembleEnterpriseAccess(ports);
  return { ...ports, send: (file, op, { kind: _selection, ...values }) => send({ providerV: 2, requestId: 'test-' + op,
    op, target: file.view.target, ...(op === 'open' ? { requestedSnapshot: file.view.snapshot } : { snapshot: file.view.snapshot }),
    ...values }) };
}
const edge = (roots, direction = 'in', relation = 'uses') => ({ kind: 'edge', roots, direction, relation });
const ordered = events => [...events].sort((a, b) => eventKey(a).localeCompare(eventKey(b)));

test('T06/T25/T31: compiled reader and independent HTTP receipt agree for fourteen selectors on each mixed view', t => {
  assert.deepEqual(remote.health().status, 'ok');
  assert.ok(!JSON.stringify(remote.health()).includes('SYNTHETIC-NONPUBLIC'));
  const initial = trace().length;
  const started = performance.now();
  for (const [file, three] of [[m1, 3], [m2, 2]]) {
    const exactRef = graphRevisions.second + '/' + id.rule + '@1';
    const choices = [
      { kind: 'inspect' },
      { kind: 'member', refs: [id.cap, graphRevisions.first + '/' + id.proof, exactRef] },
      { kind: 'member', refs: [], names: ['licence registry'] },
      { kind: 'member', refs: [exactRef.replace('@1', '@2')] },
      edge([id.cap]),
      edge([id.walkup, id.evening], 'out'),
      edge([id.locker], 'in', 'depends_on'),
      edge([id.gap]),
      { kind: 'rule', ids: [], point: graphPoint },
      { kind: 'rule', ids: [id.rule], point: graphPoint },
      { kind: 'rule', ids: [] },
      { kind: 'priority', rules: [id.rule, id.alternate] },
      { kind: 'evidenceUse', proofs: [id.proof] },
      { kind: 'search', terms: ['Inspection certificate', 'Walkup counter'], types: ['Capability', 'Scenario'] },
    ];
    const reference = projectionFileQuery(file);
    for (const [index, select] of choices.entries()) {
      const actual = query(file, select);
      const expected = reference({ ...keys(file), access: { withdrawn: [] }, select: select.kind === 'search'
        ? { ...select, terms: select.terms.map(word => word.toLowerCase()) } : select });
      assert.deepEqual(actual.view, expected.view, index);
      assert.equal(actual.complete, true, index);
      assert.deepEqual(ordered(actual.events), ordered(JSON.parse(JSON.stringify(expected.events))), JSON.stringify(select));
      if (index === 4) assert.equal(actual.events.length, three);
      if (index === 8) assert.ok(actual.events.some(event => event.value.id === id.wildcard));
    }
    const exactTerms = query(file, { kind: 'search', terms: [' ', 'INSPECTION CERTIFICATE', 'Walkup counter'], types: ['Capability'] });
    assert.deepEqual(exactTerms.events.map(event => event.value.member.id), [id.cap]);
  }
  const oldRef = graphRevisions.first + '/' + id.evening;
  assert.equal(query(m1, { kind: 'member', refs: [oldRef] }).events[0].value.member.ref, oldRef);
  assert.deepEqual(query(m2, { kind: 'member', refs: [oldRef] }).events, []);
  const comparisonCount = trace().length - initial;
  const verifyFrom = trace().length;
  assert.equal(ready(m1), m1.digest);
  assert.equal(ready(m2, remote.query, m1), m2.digest);
  const verifyCount = trace().length - verifyFrom;
  const countLog = trace().slice(initial);
  assert.ok(new Set(countLog.map(row => row.requestId)).size === countLog.length);
  assert.ok(countLog.length > 2 * new Set(countLog.map(row => row.socket)).size, 'worker reuses HTTP connections');
  assert.ok(countLog.every(row => row.data?.op === 'select' && !('query' in row.data) && !('access' in row.data)));
  t.diagnostic(JSON.stringify({ comparisonCount, verifyCount, elapsedMs: performance.now() - started,
    sockets: new Set(countLog.map(row => row.socket)).size }));

  const before = trace().length;
  assert.deepEqual(query(m2, { kind: 'rule', ids: [] }).events, []);
  assert.deepEqual(query(m2, { kind: 'priority', rules: [] }).events, []);
  assert.deepEqual(query(m2, { kind: 'evidenceUse', proofs: [] }).events, []);
  assert.deepEqual(query(m2, { kind: 'search', terms: [] }).events, []);
  assert.equal(trace().length, before);
});

test('T26/T32: owner and view fidelity are required at readback and the installed read entry', () => {
  const installed = reader([m1]);
  try {
    assert.equal(installed.send(m1, 'neighbors', edge([id.locker], 'in', 'depends_on')).items.length, 3);
    fault({ ownerSuffix: true, kind: 'edge' });
    const changed = query(m1, edge([id.locker], 'in', 'depends_on'));
    assert.equal(changed.events.length, 3);
    assert.ok(changed.events.every(event => event.value.owner.endsWith('@1') && event.value.edge.ref.endsWith('@1')));
    assert.equal(ready(m1), undefined);
    assert.equal(installed.send(m1, 'neighbors', edge([id.locker], 'in', 'depends_on')).status, 'version_mismatch');
    for (const flags of [{ missingView: true, kind: 'inspect' }, { wrongView: true, kind: 'inspect' }]) {
      fault(flags);
      assert.throws(() => ready(m1), GraphReadError);
      assert.ok(['unavailable', 'version_mismatch'].includes(installed.send(m1, 'open', { purpose: 'intake' }).status));
    }
    fault({ duplicate: true, kind: 'edge' });
    assert.throws(() => query(m1, edge([id.cap])), { status: 'inconsistent' });
  } finally { installed.close(); fault({}); }
});

test('T27: combine independent roots despite a cap and report single-root or single-name truncation', () => {
  try {
    fault({ limit: 2 });
    const separate = query(m2, edge([id.walkup, id.evening], 'out'));
    assert.equal(separate.complete, true);
    assert.equal(separate.events.length, 3);
    const truncated = query(m1, edge([id.cap]));
    assert.equal(truncated.complete, false);
    assert.ok(truncated.events.length <= 2);
    assert.equal(ready(m1), undefined);
    fault({ limit: 1, conflictingOwner: id.walkup, kind: 'edge' });
    const testConflict = edge([id.cap, id.prefix]);
    assert.equal(query(m1, testConflict).complete, false);
    // Same wire key appears with two payloads across a combined selection and a smaller retry.
    fault({ limit: 1, conflictingOwner: id.evening, kind: 'edge' });
    const causesConflict = edge([id.walkup, id.evening], 'out');
    assert.throws(() => query(m1, causesConflict), { status: 'inconsistent' });
    fault({});
    const many = projectAudience({ ...graphView('many-lockers'), lineage: 'large-directory' }, Array.from({ length: 1001 }, (_, i) =>
      graphMember({ id: 'locker.' + String(i).padStart(4, '0'), name: 'Spare locker', type: 'Object' })));
    assert.equal(writer.load(many).status, 'loaded');
    const names = query(many, { kind: 'member', refs: [], names: ['spare locker'] });
    assert.equal(names.complete, false);
    assert.equal(names.events.length, 1000);
    assert.ok(!names.events.some(event => event.value.member.id === 'locker.1000'));
    const installed = reader([many]);
    try {
      const direct = installed.send(many, 'resolve', { refs: ['locker.1000'] });
      assert.deepEqual(direct.items.map(row => row.id), ['locker.1000']);
      assert.equal(direct.coverage.state, 'complete');
      const page = installed.send(many, 'resolve', { names: ['spare locker'], pageSize: 24 });
      assert.equal(page.status, 'partial');
      assert.equal(page.coverage.state, 'more');
    } finally { installed.close(); }
  } finally { fault({}); }
});

test('T11/T27: HTTP failure, business failure, denied, unavailable, empty, and a late reply stay distinct', () => {
  const installed = reader([m1]);
  const open = () => installed.send(m1, 'open', { purpose: 'recheck' });
  try {
    for (const [flags, status] of [
      [{ reply: { status: 'error', detail: 'secret-host' } }, 'unavailable'],
      [{ httpStatus: 403, raw: 'Forbidden' }, 'denied'],
      [{ httpStatus: 503, raw: 'Offline' }, 'unavailable'],
      [{ raw: '{invalid json' }, 'unavailable'],
      [{ reply: { status: 'version_mismatch', view: null, events: [], complete: false } }, 'version_mismatch'],
      [{ reply: { status: 'denied' } }, 'denied'],
      [{ reply: { result: { status: 'ok', view: m1.view, events: [], complete: true } } }, 'unavailable'],
    ]) {
      fault(flags);
      const response = open();
      assert.equal(response.status, status);
      assert.ok(!JSON.stringify(response).includes('secret-host'));
    }
    fault({});
    assert.deepEqual(query(m1, { kind: 'member', refs: ['unknown-id'] }).events, []);
    const short = createGraphReader({ connection: { ...connection, timeoutMs: 700, maxResponseBytes: 4096 },
      authorize: allowed, report: row => diagnostics.push(row) });
    const pick = select => short.query({ ...keys(m1), access: { withdrawn: [] }, select });
    try {
      assert.equal(pick({ kind: 'inspect' }).complete, true);
      fault({ delay: 900, kind: 'member' });
      assert.throws(() => pick({ kind: 'member', refs: [id.cap] }),
        error => error.diagnostic.reason === 'timeout');
      fault({});
      assert.equal(pick({ kind: 'inspect' }).view.snapshot, m1.view.snapshot);
      fault({ raw: JSON.stringify('x'.repeat(4500)) });
      assert.throws(() => pick({ kind: 'inspect' }), error => error.diagnostic.reason === 'oversize');
      fault({});
      assert.equal(pick({ kind: 'inspect' }).complete, true);
    } finally { short.close(); }
  } finally { installed.close(); fault({}); }
});

test('T28/T29: scope, preflight and independent receipts prevent silent reload, loss and same-name replacement', () => {
  assert.equal(writer.load(negative).status, 'loaded');
  const wrong = projectionFile(m1.view, m1.events.filter(event => event.kind !== 'gap'));
  const prior = trace().filter(row => row.url === '/api/load').length;
  assert.equal(writer.load(m1).status, 'reconciled');
  assert.equal(writer.load(wrong).status, 'mismatch');
  fault({ path: '/api/query', kind: 'inspect', noDigest: true });
  assert.equal(writer.load(wrong).status, 'mismatch');
  fault({ reply: { status: 'version_mismatch', view: m1.view, events: [] }, kind: 'inspect' });
  assert.equal(writer.load(m1).status, 'unknown');
  fault({});
  assert.equal(trace().filter(row => row.url === '/api/load').length, prior);
  const missing = (change, kind) => {
    const events = m1.events.map(event => event.kind === kind ? change(event) : event);
    return projectionFile({ ...m1.view, snapshot: 'preflight-' + kind }, events);
  };
  for (const [file, code, field] of [
    [missing(event => ({ ...event, value: { ...event.value, controls: undefined } }), 'rule'), 'E_MISSING_REQUIRED', 'value.controls'],
    [missing(event => ({ ...event, value: { ...event.value, controls: '' } }), 'rule'), 'E_MISSING_REQUIRED', 'value.controls'],
    [missing(event => event.value.edge.relation === 'depends_on' ? { ...event, value: {
      ...event.value, edge: { ...event.value.edge, to: 'undiscovered.extra-field' },
    } } : event, 'edge'), 'E_DANGLING_EDGE', 'value.edge.to'],
    [projectionFile({ ...m1.view, snapshot: 'empty', revisions: [] }, []), 'E_VIEW', 'view.revisions'],
  ]) {
    const calls = trace().length;
    assert.ok(graphPreflight(file).some(issue => issue.code === code && issue.field === field));
    assert.equal(writer.load(file).status, 'rejected');
    assert.equal(trace().length, calls);
  }
  assert.equal(writer.load(projectionFile({ ...m1.view, target: 'another' }, m1.events)).status, 'denied');
  fault({ path: '/api/validate', reply: { exitCode: 2, ok: false, errors: [
    { code: 'E_MISSING_REQUIRED', index: 1, field: 'value.controls', detail: 'SYNTHETIC-NONPUBLIC' },
  ] } });
  const rejection = writer.validate(m1);
  assert.deepEqual(rejection.issues, [{ code: 'E_MISSING_REQUIRED', field: 'value.controls', index: 1 }]);
  assert.ok(!JSON.stringify(rejection).includes('SYNTHETIC-NONPUBLIC'));
  const wrongCounts = projectionFile({ ...m1.view, lineage: 'malformed-receipt', snapshot: 'wrong-count-fields' }, m1.events);
  fault({ path: '/api/load', reply: { exitCode: 0, result: 'PASS', expected: m1.events.length, actual: m1.events.length,
    missing: [], unexpected: [], mismatch: [], retention: { kept: [wrongCounts.view.snapshot], evicted: [] } } });
  assert.equal(writer.load(wrongCounts).status, 'mismatch');
  fault({ path: '/api/load', lost: true });
  const lost = projectionFile({ ...m1.view, lineage: 'lost-receipt', snapshot: 'lost-receipt' }, m1.events);
  assert.equal(writer.load(lost).status, 'unknown');
  fault({});
  assert.equal(writer.reconcile(lost).status, 'reconciled');
  assert.equal(ready(lost), lost.digest);
  fault({ path: '/api/reconcile', reply: { exitCode: 5, result: 'FAIL', missing: [], unexpected: [], mismatch: ['synthetic'] } });
  const mismatch = writer.reconcile(lost);
  assert.equal(mismatch.status, 'mismatch');
  assert.deepEqual(mismatch.differences, { missing: [], unexpected: [], mismatch: ['synthetic'] });
  fault({ path: '/api/reconcile', reply: { exitCode: 0, status: 'PASS', missing: [], unexpected: [], mismatch: [] } });
  assert.equal(writer.reconcile(lost).status, 'unknown');
  fault({});
  protectedSnapshots = [m1.view.snapshot, m2.view.snapshot, negative.view.snapshot];
  const surplus = projectionFile({ ...m1.view, snapshot: 'too-many-protected-snapshots' }, m1.events);
  const capacityBefore = trace().filter(row => row.url === '/api/load').length;
  assert.deepEqual(writer.load(surplus).issues, [{ code: 'E_RETENTION', field: 'protectedSnapshots' }]);
  assert.equal(trace().filter(row => row.url === '/api/load').length, capacityBefore);
  protectedSnapshots = [m1.view.snapshot];
  fault({ path: '/api/load', evicted: ['retention-contradiction'] });
  const pin = projectionFile({ ...m1.view, lineage: 'retention-receipt', snapshot: 'retention-contradiction' }, m1.events);
  assert.equal(writer.load(pin).status, 'mismatch');
  fault({});
  const narrow = reader([m1]);
  try {
    assert.equal(narrow.send(lost, 'open', { purpose: 'candidate' }).status, 'version_mismatch');
    const disk = createHash('sha256').update(JSON.stringify([lost.view.target, lost.view.audience, lost.view.snapshot])).digest('hex');
    unlinkSync(join(receipt, disk + '.projection.json'));
    assert.throws(() => query(lost, { kind: 'inspect' }), error => error.diagnostic.reason === 'snapshot_missing');
    assert.equal(narrow.send(m1, 'open', { purpose: 'still active' }).status, 'ok');
  } finally { narrow.close(); }
});

test('T30: installed CLI reads only authorized snapshots in isolated-trial mode and packages keep write capability separate', () => {
  assert.ok(existsSync(join(workspace, 'kit', 'api', 'enterprise-workspace.mjs')));
  assert.ok(existsSync(join(access, 'kit', 'enterprise', 'graph', 'read', 'worker.mjs')));
  assert.ok(!existsSync(join(access, 'kit', 'api', 'enterprise-workspace.mjs')));
  assert.ok(!existsSync(join(access, 'kit', 'enterprise', 'graph', 'write')));
  assert.throws(() => createGraphReader({ connection: { ...connection, mode: 'managed-gateway', trial: undefined },
    authorize: allowed }), /Invalid graph connection/);
  assert.throws(() => createGraphReader({ connection: { ...connection, authorization: 'Bearer fake-trial-token' },
    authorize: allowed }), /Invalid graph connection/);
  const trialOnly = createGraphReader({ connection: { ...connection, baseUrl: 'http://explicit-trial.invalid' }, authorize: allowed });
  try {
    assert.throws(() => trialOnly.query({ ...keys(m1), target: 'another', access: { withdrawn: [] }, select: { kind: 'inspect' } }),
      { status: 'denied' });
  } finally { trialOnly.close(); }

  const installation = join(root, 'installed');
  mkdirSync(installation);
  const config = join(installation, 'kb.graph-reading.json');
  const samplePath = kit => join(kit, 'kit', 'enterprise', 'config');
  assert.ok(existsSync(join(samplePath(access), 'graph-reader.md')));
  assert.ok(existsSync(join(samplePath(workspace), 'graph-reader.md')));
  assert.ok(existsSync(join(samplePath(workspace), 'graph-writer.md')));
  assert.ok(!existsSync(join(samplePath(access), 'graph-writer.example.json')));
  assert.ok(!existsSync(join(samplePath(access), 'graph-writer.md')));
  const guide = readFileSync(join(access, '接入说明.md'), 'utf8');
  assert.match(guide, /kit\/enterprise\/config\/graph-reader\.md/);
  assert.match(readFileSync(join(workspace, '使用说明.md'), 'utf8'), /kit\/enterprise\/config\/graph-writer\.md/);
  const writerConfigPath = join(installation, graphWritingConfiguration);
  const writerExample = JSON.parse(readFileSync(join(samplePath(workspace), 'graph-writer.example.json'), 'utf8'));
  writeFileSync(writerConfigPath, JSON.stringify({ ...writerExample, connection }));
  assert.throws(() => loadGraphTrialWriteConfig(installation), /Invalid graph trial configuration/);
  writeFileSync(writerConfigPath, JSON.stringify({ ...writerExample, expiresAt: '2090-11-03T00:00:00Z', connection }));
  const writing = loadGraphTrialWriteConfig(installation);
  const writerFromZip = createGraphWriter({ ...writing, scope: { ...writing.scope, authorizeNew: allowed },
    inspect: key => remote.query({ ...key, access: { withdrawn: [] }, select: { kind: 'inspect' } }) });
  try {
    const file = projectionFile({ ...m1.view, lineage: 'installed-writer', snapshot: 'from-zip' }, m1.events);
    assert.equal(writerFromZip.load(file).status, 'loaded');
    assert.equal(writerFromZip.reconcile(file).status, 'reconciled');
  } finally { writerFromZip.close(); }

  const readerExample = JSON.parse(readFileSync(join(samplePath(access), 'graph-reader.example.json'), 'utf8'));
  const active = { ...readerExample, expiresAt: '2090-11-03T00:00:00Z', cursorKey: 'c'.repeat(64),
    connection, bindings: [scope([m1])] };
  writeFileSync(config, JSON.stringify(active));
  const before = trace().length;
  let stderr;
  const ask = (patch = {}) => {
    const launcher = join(access, 'kb-access.cmd');
    const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '""' + launcher + '""'], {
      env: { ...process.env, KB_ENTERPRISE_READING_ROOT: installation, KB_NODE_EXE: process.execPath },
      cwd: installation, encoding: 'utf8', windowsVerbatimArguments: true,
      input: JSON.stringify({ target: m1.view.target, providerV: 2, requestId: 'cli', op: 'neighbors',
        snapshot: m1.view.snapshot, roots: [id.cap], direction: 'in', relation: 'uses', ...patch }),
    });
    assert.ifError(result.error);
    stderr = result.stderr;
    assert.doesNotMatch(stderr, /SYNTHETIC-NONPUBLIC|receipt/);
    return JSON.parse(result.stdout);
  };
  assert.equal(ask({ audience: 'chosen' }).status, 'invalid_request');
  assert.equal(ask({ cursorKey: 'chosen' }).status, 'invalid_request');
  assert.equal(ask({ target: 'another' }).status, 'denied');
  assert.equal(ask({ snapshot: m2.view.snapshot }).status, 'version_mismatch');
  assert.equal(trace().length, before);
  assert.equal(ask().items.length, 3);
  assert.equal(stderr, '');
  assert.ok(readdirSync(receipt).some(file => file.endsWith('.projection.json')));
  const sqlite = join(installation, 'kb.reading.json');
  const beforeConflict = trace().length;
  writeFileSync(sqlite, '{}');
  assert.equal(ask().status, 'unavailable');
  assert.equal(trace().length, beforeConflict);
  unlinkSync(sqlite);

  writeFileSync(config, JSON.stringify({ ...active, diagnostics: true }));
  fault({ path: '/api/query', kind: 'inspect', httpStatus: 503, raw: 'private-backend-detail' });
  try {
    const requestId = 'synthetic-private-client-id';
    assert.equal(ask({ requestId }).status, 'unavailable');
    const diagnosis = JSON.parse(stderr);
    assert.equal(diagnosis.requestId, trace().at(-1).requestId);
    assert.equal(diagnosis.kbRequestDigest, createHash('sha256').update(requestId).digest('hex'));
    assert.deepEqual([diagnosis.operation, diagnosis.status, diagnosis.reason, diagnosis.httpStatus], ['query', 'unavailable', 'http', 503]);
    assert.doesNotMatch(stderr, /private-backend-detail|synthetic-private-client-id|127\.0\.0\.1|Authorization/);
  } finally { fault({}); }
  const last = trace().length;
  writeFileSync(config, JSON.stringify({ ...active, expiresAt: '2020-01-01T00:00:00Z' }));
  assert.equal(ask().status, 'denied');
  writeFileSync(config, JSON.stringify({ ...active, bindings: [scope([m1], { views: [ {
    ...scope([m1]).views[0], commitment: 'both', search: 'verified',
  } ] })] }));
  assert.equal(ask().status, 'unavailable');
  assert.equal(trace().length, last);

  let grant = scope([m1]);
  const ports = graphReadingPorts({ connection, bind: () => grant, cursorKey: Buffer.alloc(32, 4) });
  const live = assembleEnterpriseAccess(ports);
  const query = { providerV: 2, requestId: 'dynamic-withdrawal', op: 'neighbors',
    target: m1.view.target, snapshot: m1.view.snapshot, roots: [id.cap], direction: 'in', relation: 'uses' };
  try {
    assert.equal(live(query).items.length, 3);
    grant = { ...grant, withdrawn: [id.evening] };
    assert.deepEqual(live(query).items.map(row => row.from), [id.walkup]);
    const previous = trace().length;
    grant = undefined;
    assert.equal(live(query).status, 'denied');
    assert.equal(trace().length, previous);
  } finally { ports.close(); }
});

test('T28 retention capacity prevents evicting a protected active version across writers', () => {
  const lineage = 'explicit-retention-trial';
  const [a, b, c, d, e, f] = ['A-active', 'B-candidate', 'C-failed-at-activation', 'D-retry', 'E-unattested', 'F-after-unknown']
    .map(snapshot => projectionFile({ ...m1.view, lineage, snapshot }, m1.events));
  const inspect = key => remote.query({ ...key, access: { withdrawn: [] }, select: { kind: 'inspect' } });
  const write = scope => createGraphWriter({ connection, scope: { ...trial, ...scope }, inspect });
  const protect = () => [a.view.snapshot];
  let protectedLine = [];
  const first = write({ protectedSnapshots: () => protectedLine });
  const disk = join(root, 'last-trial-retention.json');
  let resumed;
  let missingEvidence;
  try {
    assert.equal(first.load(a).status, 'loaded');
    protectedLine = protect();
    assert.equal(first.load(b).status, 'loaded');
    const candidate = first.load(c);
    assert.equal(candidate.status, 'loaded');
    assert.deepEqual(new Set(candidate.retention.kept), new Set([a.view.snapshot, b.view.snapshot, c.view.snapshot]));
    writeFileSync(disk, JSON.stringify({ ...keys(a), lineage, kept: candidate.retention.kept }));
    const writes = () => trace().filter(row => row.url === '/api/load').length;
    const baseline = writes();
    const blocked = first.load(d);
    assert.deepEqual(blocked.issues, [{ code: 'E_RETENTION', field: 'retention.kept' }]);
    assert.equal(writes(), baseline);
    assert.equal(query(a, { kind: 'inspect' }).complete, true);

    // Re-create the adapter as a separate caller using only the retained evidence persisted by the host.
    first.close();
    resumed = write({ protectedSnapshots: protect, retentionEvidence: () => JSON.parse(readFileSync(disk, 'utf8')) });
    assert.deepEqual(resumed.load(d).issues, [{ code: 'E_RETENTION', field: 'retention.kept' }]);
    missingEvidence = write({ protectedSnapshots: protect, retentionEvidence: () => undefined });
    assert.deepEqual(missingEvidence.load(d).issues, [{ code: 'E_RETENTION', field: 'retention.kept' }]);
    assert.equal(writes(), baseline);
    assert.equal(query(a, { kind: 'inspect' }).complete, true);

    // Without an active result to protect, a disposable trial can deliberately rotate its three snapshots.
    const disposable = write({});
    try {
      const rotated = disposable.load(d);
      assert.equal(rotated.status, 'loaded');
      assert.deepEqual(rotated.retention.evicted, [a.view.snapshot]);
      assert.throws(() => query(a, { kind: 'inspect' }), error => error.diagnostic.reason === 'snapshot_missing');
      fault({ path: '/api/load', emptyKept: true });
      const unproven = disposable.load(e);
      assert.notEqual(unproven.status, 'loaded');
      assert.equal(disposable.reconcile(e).status, 'reconciled');
      assert.equal(query(e, { kind: 'inspect' }).complete, true);
    } finally { disposable.close(); fault({}); }

    const unknown = write({ protectedSnapshots: () => [d.view.snapshot] });
    try {
      const baseline = writes();
      assert.deepEqual(unknown.load(f).issues, [{ code: 'E_RETENTION', field: 'retention.kept' }]);
      assert.equal(writes(), baseline);
      assert.equal(query(d, { kind: 'inspect' }).complete, true);
    } finally { unknown.close(); }
  } finally { first.close(); resumed?.close(); missingEvidence?.close(); fault({}); }
});

test('a possible write with a lost receipt still consumes protected-line capacity', () => {
  const lineage = 'lost-receipt-with-protection';
  const [a, b, c, d] = ['active', 'candidate', 'lost', 'retry'].map(snapshot =>
    projectionFile({ ...m1.view, snapshot, lineage }, m1.events));
  const inspect = key => remote.query({ ...key, access: { withdrawn: [] }, select: { kind: 'inspect' } });
  const makeWriter = scope => createGraphWriter({ connection, scope: { ...trial, ...scope }, inspect });
  const first = makeWriter({});
  let resumed;
  let recovered;
  try {
    assert.equal(first.load(a).status, 'loaded');
    const recorded = first.load(b);
    assert.equal(recorded.status, 'loaded');
    first.close();
    const oldEvidence = { target: a.view.target, audience: a.view.audience, lineage, kept: recorded.retention.kept };
    const protect = () => [a.view.snapshot];
    resumed = makeWriter({ protectedSnapshots: protect, retentionEvidence: () => oldEvidence });
    fault({ path: '/api/load', snapshot: c.view.snapshot, lost: true });
    assert.equal(resumed.load(c).status, 'unknown');
    fault({});
    const writes = trace().filter(row => row.url === '/api/load').length;
    assert.equal(resumed.reconcile(c).status, 'reconciled');
    assert.deepEqual(resumed.load(d).issues, [{ code: 'E_RETENTION', field: 'retention.kept' }]);

    // The dedicated fixture now proves all three retained slots by direct reads of the original views.
    const kept = [a, b, c].map(file => query(file, { kind: 'inspect' }).view.snapshot);
    recovered = makeWriter({ protectedSnapshots: protect, retentionEvidence: () => ({ ...oldEvidence, kept }) });
    assert.deepEqual(recovered.load(d).issues, [{ code: 'E_RETENTION', field: 'retention.kept' }]);
    assert.equal(trace().filter(row => row.url === '/api/load').length, writes);
    assert.equal(query(a, { kind: 'inspect' }).complete, true);
  } finally { first.close(); resumed?.close(); recovered?.close(); fault({}); }
});
