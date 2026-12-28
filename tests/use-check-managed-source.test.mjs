import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kb-use-check-managed-source-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const archive = packageWorkspace(temp);
const fixture = createTrial(join(temp, 'member-access'), archive);
const kit = path => import(pathToFileURL(join(fixture.w, 'kit', path)).href);
const { assembleManagedWorkspace } = await kit('api/managed-workspace.mjs');
const { renderRecord } = await kit('knowledge/format.mjs');
const { evidence } = await kit('knowledge/reconstruction/evidence.mjs');
const { storedEvidence } = await kit('knowledge/merge.mjs');
const { unversionedRef } = await kit('knowledge/projection/formal-identity.mjs');

const sourceId = 'warehouse-catalog';
const fixedPin = { revision: 'sealed-records', scope: 'desk-readers' };
const point = { controls: 'object.delivery', use: 'object.self-service', event: '核对', stage: '登记' };
const goal = '说明自助柜办理设备领用时保留哪种交付记录？';
function sourceMember(path, locator, raw) {
  const text = raw + '\n';
  const proof = storedEvidence(evidence('fixture-task', sourceId, path, '1-1', fixedPin.revision, raw));
  const descriptor = { path, locator, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
  return { path, raw, text, proof, descriptor };
}
const locations = ['north', 'south'].map(lane => {
  const raw = JSON.stringify({ lane, ...(lane === 'north' ? { previousLane: 'south' } : {}),
    outcome: lane === 'north' ? '蓝签已登记' : '白签已登记' });
  const id = 'rule.' + lane + '-receipt';
  return { ...sourceMember(lane + '-observation.md', lane, raw), lane, id, memberRef: id + '/receipt' };
});
const shared = sourceMember('desk-scope.md', 'scope', '设备领用交付在自助柜办理，并登记当次交付记录。');
const members = [...locations, shared];

const pages = [
  shared.proof,
  { id: point.controls, type: 'Capability', name: '设备领用交付', evidence: [shared.proof.id] },
  { id: point.use, type: 'Scenario', name: '自助柜办理设备领用', evidence: [shared.proof.id],
    links: [{ id: 'delivery', rel: 'uses', to: point.controls, kind: 'observation', scope: '交付', evidence: [shared.proof.id] }] },
  ...locations.flatMap(({ lane, id, proof }) => [proof, {
    id, type: 'BusinessRule', name: '自助柜设备领用交付记录 ' + lane,
    evidence: [], controls: point.controls, applies_to: [point.use],
    claims: [{ id: 'receipt', kind: 'observation', scope: '设备领用交付', label: '交付记录 ' + lane,
      text: '办理设备领用后登记当次交付记录。', event: point.event, stage: point.stage,
      when: { '窗口': lane }, effect: { returns: lane === 'north' ? '蓝签已登记' : '白签已登记' }, evidence: [proof.id] }],
  }]),
];
const records = join(fixture.k, 'kb');
mkdirSync(records);
for (const page of pages) writeFileSync(join(records, page.id + '.md'), renderRecord(page));
fixture.git('add', '--', 'kb');
fixture.git('commit', '-qm', 'Use-check managed source reference fixtures');

const inactive = () => ({ status: 'raw', reason: 'inactive' });
let investigate = true;
let withheld;
const reads = [];
const questions = locations.map(({ lane }) => ({ id: 'record-' + lane, question: goal,
  role: '交付人员', purpose: 'impact', inputs: { '窗口': lane } }));
const api = assembleManagedWorkspace(fixture.w, {
  version: 'managed-source-evidence-fixture',
  sourceProvider: {
    sourceV: 1, version: 'sealed-warehouse',
    open({ id, revision }) {
      return id === sourceId && (!revision || revision === fixedPin.revision) ? { status: 'ok', pin: fixedPin } : { status: 'denied' };
    },
    list({ id, pin }) {
      assert.equal(id, sourceId);
      assert.deepEqual(pin, fixedPin);
      return { status: 'ok', pin, members: members.map(row => row.descriptor) };
    },
    read({ id, pin, member }) {
      assert.equal(id, sourceId);
      assert.deepEqual(pin, fixedPin);
      reads.push(member.path);
      const row = members.find(row => row.path === member.path);
      if (!row || member.path === withheld || !investigate) return { status: 'denied' };
      assert.deepEqual(member, row.descriptor);
      return { status: 'ok', pin, member, text: row.text };
    },
    diff: () => assert.fail('This check uses one fixed source revision'),
  },
  useFeedback: { version: 'authorized-fixture-origins', read({ pin, refs }) {
    const items = locations.flatMap(({ lane, raw, path, proof, memberRef }, index) => {
      // The reviewer can know a receipt exists without still being able to read its original.
      const bound = evidence(pin.task, sourceId, path, '1-1', fixedPin.revision, raw);
      const current = { id: lane, item: pin.item, question: questions[index], origin: {
        sourceRef: bound.id, position: { source: sourceId, path, snapshot: fixedPin.revision,
          version: fixedPin.revision, lines: '1-1', digest: bound.digest },
        evidence: proof.id, memberRef, point, role: 'positive', fields: { '窗口': 'lane' }, eventAt: '2026-06-01',
      } };
      const earlier = { ...current, id: lane + '-earlier', origin: { ...current.origin,
        fields: { '窗口': 'previousLane' }, eventAt: '2026-05-01' } };
      return (lane === 'north' ? [current, earlier] : [current]).filter(row => !refs || refs.includes(row.id));
    });
    return { coverage: 'complete', items };
  } },
}, { select: inactive, recheck: inactive }, {
  conventionWorkspaceV: 1,
  grant(_pin, purpose) {
    return purpose === 'review' || purpose === 'investigate' && investigate
      ? { actor: 'fixture-author', scope: 'desk-readers' } : undefined;
  },
});

function readbackReferences(items, row) {
  return items.some(item => item.kind === 'readback' && !item.position &&
    item.refs.some(ref => row.memberRef === unversionedRef(ref)));
}

test('author checks disclose each managed-source clause only while its exact original is authorized', async t => {
  const registered = await api.run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1,
    sources: [{ id: sourceId, kind: 'managed' }], knowledge: { id: 'shared', root: '../knowledge', ref: 'refs/heads/main' } }));
  assert.equal(registered.result, 'applied');
  const start = await api.run(['build', '--source', sourceId, '--goal-file', '-'], goal);
  assert.equal(start.result, 'waiting_for_analysis');
  const command = ['try-read', start.task, '--check'];
  const details = async () => {
    const report = await api.run([...command, '--section', '/items', '--page-size', '50']);
    assert.ok(report.review?.records, JSON.stringify(report));
    return report.review.records.map(row => row.value);
  };

  let authorized;
  await t.test('both readable originals appear in normal readback and replay against each bound occurrence', async () => {
    const ordinary = await api.run(['try-read', start.task, '--request-file', '-'], JSON.stringify({
      op: 'ask', requestId: 'ordinary-control', questions,
    }));
    assert.equal(ordinary.status, 'ok');
    for (const row of locations) assert.ok(JSON.stringify(ordinary.results).includes(row.memberRef), row.memberRef);

    const result = await api.run(command);
    authorized = result.useCheck.at;
    assert.ok(authorized);
    const items = await details();
    for (const row of locations) {
      assert.ok(readbackReferences(items, row), row.memberRef);
      const replay = items.find(item => item.kind === 'readback' && item.position?.path === row.path && item.input?.['窗口'] === row.lane);
      assert.equal(replay?.after?.state, 'hit', JSON.stringify(replay));
      assert.equal(replay?.input?.['窗口'], row.lane);
    }
    const earlier = items.find(item => item.kind === 'readback' &&
      item.position?.path === locations[0].path && item.input?.['窗口'] === 'south');
    assert.equal(earlier?.after?.state, 'excluded', JSON.stringify(earlier));
  });

  await t.test('withdrawing one exact original keeps the other clause readable', async () => {
    withheld = locations[1].path;
    reads.length = 0;
    const result = await api.run(command);
    assert.equal(result.result, 'ok');
    const items = await details();
    const serialized = JSON.stringify({ summary: result.useCheck, items });
    assert.ok(readbackReferences(items, locations[0]), locations[0].memberRef);
    assert.ok(!serialized.includes(locations[1].memberRef));
    assert.ok(!serialized.includes(locations[1].proof.id));
    assert.ok(!serialized.includes(locations[1].path));
    assert.ok(reads.includes(locations[0].path));
    assert.ok(reads.includes(locations[1].path));
    assert.notEqual(result.useCheck.at, authorized);
  });

  await t.test('review without investigation returns neither clause nor original handle', async () => {
    withheld = undefined;
    investigate = false;
    reads.length = 0;
    const result = await api.run(command);
    assert.equal(result.result, 'ok');
    const items = await details();
    const serialized = JSON.stringify({ summary: result.useCheck, items });
    for (const row of members) {
      if (row.memberRef) assert.ok(!serialized.includes(row.memberRef));
      assert.ok(!serialized.includes(row.proof.id));
      assert.ok(!serialized.includes(row.path));
    }
    assert.deepEqual(reads, []);
  });
});

test('nine authorized managed origins stay visible without rereading a shared file for each line', async t => {
  const sandbox = createTrial(join(temp, 'nine-origins'), archive);
  const names = ['saffron', 'indigo', 'topaz', 'zircon', 'sorrel', 'onyx', 'tundra', 'ruby', 'jade'];
  const bundled = 'combined-receipts.md';
  // These uses share their scope evidence even though each clause cites a separate observation.
  const scopeText = '各个取件口均由同名的受理台完成交付核对。';
  const scopeProof = storedEvidence(evidence('fixture-task', sourceId, bundled, '1-1', fixedPin.revision, scopeText));
  const rows = names.map((name, index) => {
    const path = index === names.length - 1 ? 'single-receipt.md' : bundled;
    const line = path === bundled ? 3 + index * 2 : 1;
    const raw = JSON.stringify({ desk: name, receipt: name + '-recorded' });
    const proof = storedEvidence(evidence('fixture-task', sourceId, path, line + '-' + line, fixedPin.revision, raw));
    return { name, path, raw, proof, memberRef: 'rule.' + name + '/receipt' };
  });
  const bundleText = [scopeText, ...rows.slice(0, -1).map(row => row.raw)].join('\n\n') +
    '\n\n~~~text\n' + 'x'.repeat(60 * 1024) + '\n~~~\n';
  const single = sourceMember(rows.at(-1).path, 'detached', rows.at(-1).raw);
  const combined = { path: bundled, text: bundleText, descriptor: { path: bundled, locator: 'combined',
    bytes: Buffer.byteLength(bundleText), sha256: createHash('sha256').update(bundleText).digest('hex') } };
  const available = [combined, single];
  assert.ok(combined.descriptor.bytes > 60 * 1024 && combined.descriptor.bytes < 64 * 1024);

  const records = [scopeProof, ...rows.flatMap(({ name, proof }) => {
    const control = 'object.' + name;
    const use = 'use.' + name;
    return [proof,
      { id: control, type: 'Capability', name, evidence: [scopeProof.id] },
      { id: use, type: 'Scenario', name: name + ' pickup', evidence: [scopeProof.id],
        links: [{ id: 'control', rel: 'uses', to: control, kind: 'observation', scope: name, evidence: [scopeProof.id] }] },
      { id: 'rule.' + name, type: 'BusinessRule', name: name + ' receipt', evidence: [], controls: control, applies_to: [use],
        claims: [{ id: 'receipt', kind: 'observation', label: name + ' receipt', scope: name,
          text: 'Use the recorded receipt for ' + name + '.', event: '核对', stage: '登记',
          when: { '窗口': name }, effect: { returns: name + '-recorded' }, evidence: [proof.id] }] }];
  })];
  const directory = join(sandbox.k, 'kb');
  mkdirSync(directory);
  for (const record of records) writeFileSync(join(directory, record.id + '.md'), renderRecord(record));
  sandbox.git('add', '--', 'kb');
  sandbox.git('commit', '-qm', 'Nine exact managed origins');

  const fetched = [];
  let revoked;
  const api = assembleManagedWorkspace(sandbox.w, { version: 'nine-origin-fixture', sourceProvider: {
    sourceV: 1, version: 'managed-receipts',
    open({ id, revision }) {
      return id === sourceId && (!revision || revision === fixedPin.revision) ? { status: 'ok', pin: fixedPin } : { status: 'denied' };
    },
    list({ pin }) { return { status: 'ok', pin, members: available.map(row => row.descriptor) }; },
    read({ pin, member }) {
      assert.deepEqual(pin, fixedPin);
      const row = available.find(row => row.path === member.path);
      if (!row || row.path === revoked) return { status: 'denied' };
      assert.deepEqual(member, row.descriptor);
      fetched.push(member.path);
      return { status: 'ok', pin, member, text: row.text };
    },
    diff: () => assert.fail('This check uses a fixed source revision'),
  } }, { select: inactive, recheck: inactive }, {
    conventionWorkspaceV: 1,
    grant: () => ({ actor: 'fixture-author', scope: 'desk-readers' }),
  });
  assert.equal((await api.run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1,
    sources: [{ id: sourceId, kind: 'managed' }], knowledge: { id: 'shared', root: '../knowledge', ref: 'refs/heads/main' } }))).result, 'applied');
  const started = await api.run(['build', '--source', sourceId, '--goal-file', '-'], 'saffron');
  assert.equal(started.result, 'waiting_for_analysis');
  const command = ['try-read', started.task, '--check'];
  const questions = names.map(name => ({ id: 'receipt-' + name, question: name, role: '交付人员', purpose: 'explain' }));
  async function inspect(at, requestId) {
    assert.ok(at);
    const receipt = await api.run([...command, '--request-file', '-'], JSON.stringify({ requestId, at, questions }));
    assert.equal(receipt.result, 'ok');
    fetched.length = 0;
    const page = await api.run([...command, '--section', '/items', '--page-size', '100']);
    assert.ok(page.review?.records, JSON.stringify(page));
    assert.equal(page.review.more, false);
    const bundledReads = fetched.filter(path => path === bundled).length;
    t.diagnostic(requestId + ': ' + bundledReads + ' fetches / ' + bundledReads * combined.descriptor.bytes + ' bytes for the shared file');
    return { items: page.review.records.map(record => record.value), bundledReads, receipt };
  }

  await t.test('all nine exact proof locations are visible with a bounded number of whole-file reads', async () => {
    const { items, bundledReads } = await inspect(started.useCheck.at, 'nine-authorized');
    assert.deepEqual(rows.filter(row => readbackReferences(items, row)).map(row => row.name), names);
    assert.ok(bundledReads > 0 && bundledReads <= 2, 'the managed file is fetched for each line');
  });

  await t.test('withdrawing the detached member preserves the other eight clauses', async () => {
    revoked = single.path;
    const updated = await api.run(command);
    const { items, receipt } = await inspect(updated.useCheck.at, 'one-revoked');
    assert.deepEqual(rows.filter(row => readbackReferences(items, row)).map(row => row.name), names.slice(0, -1));
    const serialized = JSON.stringify({ items, summary: receipt.useCheck });
    assert.ok(!serialized.includes(rows.at(-1).proof.id));
    assert.ok(!serialized.includes(single.path));
  });
});
