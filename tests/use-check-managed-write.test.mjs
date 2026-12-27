import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-use-check-managed-write-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(base);

function receipt({ useCheck: _check, replay: _replay, ...write }) {
  return write;
}

function candidate(result, name) {
  assert.equal(result.useCheck?.subject, 'candidate', JSON.stringify(result.useCheck));
  const readback = result.useCheck.items.find(item => item.kind === 'readback' &&
    item.basis === 'author_check' && item.observation === 'present');
  assert.ok(readback?.summary.includes(name), JSON.stringify(result.useCheck));
  assert.ok(readback.refs.length, 'the original question should actually return a candidate reference');
}

test('managed writes and replays keep the receipt and show only the currently authorized candidate', async t => {
  const fixture = createTrial(join(base, 'work'), zip);
  const documents = [
    { source: 'office', path: 'office.txt', root: fixture.publicRoot, name: '设备领用交付凭证',
      action: '设备领用交付凭证由经办人核对。', note: '经办人保存纸质存根。', final: '登记本同时保留交付日期。' },
    { source: 'restricted', path: 'restricted.txt', root: fixture.privateRoot, name: '设备领用通行凭证',
      action: '设备领用通行凭证由值班人核对。', note: '夜间巡检签注保存在柜内。', final: '值班簿同时保留交接日期。' },
  ];
  for (const doc of documents) {
    writeFileSync(join(doc.root, doc.path), `# ${doc.name}\n\n现行条款 1　${doc.action}${doc.note}${doc.final}\n`);
  }
  const { assembleManagedWorkspace } = await import(pathToFileURL(join(fixture.w, 'kit/api/managed-workspace.mjs')).href);
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  let rootItem;
  let deniedItem;
  let deniedReview = false;
  let revokeOnInvestigation = false;
  const api = assembleManagedWorkspace(fixture.w, { version: 'managed-write-check',
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'synthetic-desk', period: 'current' } },
  }, { select: inactive, recheck: inactive }, {
    conventionWorkspaceV: 1,
    grant(pin, purpose) {
      if (purpose === 'investigate' && pin.item === rootItem && revokeOnInvestigation) {
        revokeOnInvestigation = false;
        deniedReview = true;
      }
      if (purpose === 'review' && (deniedReview || pin.item === deniedItem)) return undefined;
      return { actor: 'fixture-author', scope: 'work/' + pin.item };
    },
  });
  const start = await fixture.initManaged(api);
  const { task } = start;
  rootItem = start.next.item;
  const observe = async doc => {
    const work = start.items.find(work => work.investigation?.source === doc.source && work.investigation.path === doc.path);
    assert.ok(work, JSON.stringify(start.items));
    const read = await api.run(['read', task, '--item', work.item, '--source', doc.source, '--path', doc.path, '--lines', '1-3']);
    assert.equal(read.result, 'ok');
    assert.ok(read.evidence);
    return { ...doc, item: work.item, evidence: read.evidence };
  };
  const a = await observe(documents[0]);
  const b = await observe(documents[1]);
  assert.notEqual(a.item, b.item);

  const at = async () => (await api.run(['review', task, '--summary'])).writeRevision;
  const apply = (request, revision, intents) => ({ request, at: revision, mode: 'apply', intents });
  const claim = (doc, target, id, text) => ({ id, op: 'claim', item: doc.item, target, kind: 'document', text, basis: [doc.evidence] });
  const register = async (doc, request) => apply(request, await at(), [
    { id: 'identity', op: 'object', item: doc.item, group: 'register', name: doc.name, type: 'Capability',
      anchor: doc.name, basis: [doc.evidence] },
    { ...claim(doc, '@identity', 'practice', doc.action), group: 'register' },
  ]);
  const bRequest = await register(b, 'write-b');
  const bWrite = await api.write(task, bRequest);
  assert.equal(bWrite.result, 'saved', JSON.stringify(bWrite));
  const bReplay = await api.write(task, bRequest);
  const aRequest = await register(a, 'write-a-after-b');
  const aWrite = await api.write(task, aRequest);
  assert.equal(aWrite.result, 'saved', JSON.stringify(aWrite));
  const aRef = aWrite.items.find(item => item.id === 'identity')?.ref;
  assert.ok(aRef);
  const aReplay = await api.write(task, aRequest);

  deniedItem = b.item;
  await assert.rejects(api.write(task, bRequest), { result: 'out_of_scope' });
  await assert.rejects(api.recoverWrite(task, bRequest.request), { result: 'out_of_scope' });
  const aOnlyRequest = apply('write-a-with-b-hidden', await at(), [claim(a, aRef, 'regional-note', a.note)]);
  const aOnly = await api.write(task, aOnlyRequest);
  assert.equal(aOnly.result, 'saved', JSON.stringify(aOnly));
  const aOnlyReplay = await api.write(task, aOnlyRequest);
  const aOnlyDetails = await api.run(['try-read', task, '--check', '--section', '/items']);

  const timedRequest = apply('write-a-then-revoke', await at(), [claim(a, aRef, 'last-note', a.final)]);
  revokeOnInvestigation = true;
  const afterRevocation = await api.write(task, timedRequest);
  const triggered = deniedReview;
  if (triggered) await assert.rejects(api.recoverWrite(task, timedRequest.request), { result: 'out_of_scope' });
  deniedReview = false;
  revokeOnInvestigation = false;
  const restored = await api.write(task, timedRequest);

  await t.test('full review grants let a write read back its candidate even when another work item has already written', () => {
    for (const [saved, replayed, doc] of [[bWrite, bReplay, b], [aWrite, aReplay, a]]) {
      assert.equal(replayed.replay, true);
      assert.deepEqual(receipt(replayed), receipt(saved));
      candidate(saved, doc.name);
      candidate(replayed, doc.name);
    }
  });

  await t.test('an A-only write and its replay show A and withhold the submitted B', () => {
    assert.equal(aOnlyReplay.replay, true);
    assert.deepEqual(receipt(aOnlyReplay), receipt(aOnly));
    const privateRef = bWrite.items.find(item => item.id === 'identity')?.ref;
    assert.ok(privateRef);
    const privateValues = [b.item, b.evidence, b.name, b.path, b.action, privateRef];
    for (const reply of [aOnly, aOnlyReplay]) {
      candidate(reply, a.name);
      assert.equal(reply.useCheck.counts.observed, aOnlyDetails.review.records.length);
      assert.equal(reply.useCheck.items.filter(item => item.kind === 'readback').length, 1);
    }
    const visible = JSON.stringify([aOnly, aOnlyReplay, aOnlyDetails]);
    for (const privateValue of privateValues) assert.equal(visible.includes(privateValue), false, privateValue);
  });

  await t.test('review revoked after the write keeps the committed receipt and gives no scoped details', () => {
    assert.equal(afterRevocation.result, 'saved');
    assert.equal(restored.replay, true);
    assert.deepEqual(receipt(restored), receipt(afterRevocation));
    assert.equal(triggered, true, 'the review grant should be revoked during the post-write check');
    assert.deepEqual(afterRevocation.useCheck, { v: 'kb.use-check/1', coverage: 'denied', stop: 'limited', more: false });
    candidate(restored, a.name);
  });
});
