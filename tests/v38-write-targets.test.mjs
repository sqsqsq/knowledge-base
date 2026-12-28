import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { author, launch, load, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';

const source = 'guide';
const name = '展签登记';
const original = '展签登记时只需核对颜色。';
const neighbor = '归还展签时必须保留原编号。';
const corrected = '展签登记时须同时核对颜色和箱号。';

function task(run, goal = '展签登记和归还要核对哪些信息？') {
  const opened = run(['build', '--source', source, '--goal-file', '-'], goal);
  const { task } = opened;
  const item = opened.next?.item;
  assert.ok(task && item, JSON.stringify(opened));
  const read = (work = item, path = 'notes.md') => run(['read', task, '--item', work, '--source', source, '--path', path]);
  return { task, item, items: opened.items, read, ...author(run, task) };
}

function request(run, task, at, requestId, intents, mode = 'preview') {
  return run(['write', task, '--request-file', '-'], { request: requestId, at, mode, intents });
}

test('a current formal reading address edits only the authorized matching member', async t => {
  const products = unpackProducts(t);
  const sandbox = products.sandbox('signs');
  const { run, root, w, k } = sandbox;
  const material = join(root, 'notes.md');
  const companion = join(root, 'return.md');
  writeFileSync(material, `# ${name}\n\n${original}\n${neighbor}\n`);
  writeFileSync(companion, `# 归还记录\n\n${neighbor}\n`);
  const registration = sandbox.source(source, { 'notes.md': material, 'return.md': companion });
  sandbox.init([registration]);
  const empty = sandbox.git('rev-parse', 'HEAD');
  const seeded = task(run);
  const prior = seeded.read();
  const first = seeded.write(seeded.form('establish', [
    ['sign', 'object', { item: seeded.item, name, type: 'Capability', anchor: name, basis: prior.evidence }],
    ['color', 'claim', { item: seeded.item, target: '@sign', kind: 'document', text: original, basis: prior.evidence }],
    ['return', 'claim', { item: seeded.item, target: '@sign', kind: 'document', text: neighbor, basis: prior.evidence }],
    ['other', 'object', { item: seeded.item, name, type: 'Capability', anchor: '保留原编号', basis: prior.evidence }],
  ]));
  assert.ok(first.items.every(row => row.status === 'saved'), JSON.stringify(first.items));
  const maintained = first.changes.added.find(row => row.after.claims?.some(claim => claim.text === original));
  assert.ok(maintained);
  const published = await mergePatch(sandbox, seeded.task, run(['prepare', seeded.task]));

  const target = sandbox.label;
  const audience = 'ordinary-reader';
  const index = launch(root, join(w, 'kit', 'cli', 'kb-index.cmd'), [], JSON.stringify({
    root: k, ref: 'refs/heads/main', target, audience, output: join(root, 'reading.sqlite'),
  }));
  assert.equal(index.code, 0, JSON.stringify(index.body));
  const { snapshot, output, knownAt } = index.body;
  writeFileSync(join(products.access, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey: 'd'.repeat(64), targets: [{
    id: target, audience, current: snapshot, snapshots: [{ snapshot, path: output, knownAt }],
  }] }));
  const reader = (op, fields) => {
    const response = launch(products.base, join(products.access, 'kb-access.cmd'), [], JSON.stringify({
      providerV: 2, target, op, requestId: op, snapshot, ...fields,
    }));
    assert.equal(response.code, 0, JSON.stringify(response.body));
    return response.body;
  };
  const named = reader('resolve', { names: [name] }).items.filter(row => row.name === name);
  assert.equal(named.length, 2);
  const record = named.find(row => row.id === maintained.id);
  assert.equal(record?.kind, 'record');
  const other = named.find(row => row.id !== record.id);
  const [publishedRecord] = reader('fetch', { refs: [record.ref], projection: 'record' }).items;
  const publishedClaim = publishedRecord?.record?.claims.find(row => row.text === original);
  assert.ok(publishedClaim?.id, JSON.stringify(publishedRecord));
  const [member] = reader('fetch', { refs: [record.id + '/' + publishedClaim.id], projection: 'clause' }).items;
  assert.equal(member?.clause?.text, original);
  assert.equal(member.member.page, record.id);
  assert.equal(member.member.kind, 'clause');
  assert.ok(member.member.ref.startsWith(published + '/'));
  const [oldProof] = member.evidence;
  assert.ok(oldProof?.startsWith(published + '/'));

  writeFileSync(join(registration.root, 'notes.md'), `# ${name}\n\n${corrected}\n${neighbor}\n`);
  const maintenance = task(run);
  const current = maintenance.read();
  assert.notEqual(current.evidence, prior.evidence);
  assert.match(current.content, /颜色和箱号/u);
  const summary = maintenance.review();
  const firstPage = run(['review', maintenance.task, '--section', '/writeReferences', '--page-size', '1']);
  assert.ok(firstPage.review.nextCursor);
  const refs = run(['review', maintenance.task, '--section', '/writeReferences', '--page-size', '100']);
  const listed = refs.review.records.map(row => row.value);
  const short = listed.find(row => row.kind === 'claim' && row.name === original);
  const currentBasis = listed.find(row => row.kind === 'evidence' && row.name === 'notes.md');
  assert.ok(short?.ref && short.ref !== member.member.ref);
  assert.ok(currentBasis?.ref);
  const intent = { id: 'edit', op: 'replace', item: maintenance.item, target: short.ref, text: corrected, basis: [current.evidence] };
  const at = summary.writeRevision;
  const preview = (id, ...intents) => request(run, maintenance.task, at, id, intents);
  const byShort = preview('short-preview', intent);
  assert.equal(byShort.items[0].status, 'preview', JSON.stringify(byShort.items));
  const byRead = preview('formal-preview', { ...intent, target: member.member.ref });
  assert.equal(byRead.items[0].status, 'preview', JSON.stringify(byRead.items));
  assert.equal(byRead.items[0].ref, byShort.items[0].ref);
  assert.deepEqual(byRead.delta, byShort.delta);

  const stable = preview('stable-preview', { ...intent, target: member.member.id, basis: [currentBasis.ref] });
  assert.equal(stable.items[0].status, 'preview');
  assert.deepEqual(stable.delta, byShort.delta);

  const add = { ...intent, op: 'claim', kind: 'document', text: '展签登记也要核对箱号。' };
  const object = preview('formal-object', { ...add, target: record.ref });
  assert.equal(object.items[0].status, 'preview', JSON.stringify(object.items));
  assert.equal(object.delta.find(row => row.id === record.id)?.after.claims.at(-1)?.text, add.text);
  const ambiguous = preview('same-name', { ...add, target: name }).items[0];
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.choices?.filter(row => row.kind === 'object').length, 2);
  assert.equal(preview('wrong-kind', { ...add, target: member.member.ref }).items[0].status, 'unsupported');
  const stale = preview('wrong-version', { ...intent, target: empty + '/' + member.member.id }).items[0];
  assert.equal(stale.status, 'stale_input');
  assert.match(stale.reason, /正式目标版本/u);
  assert.equal(preview('wrong-member-revision', { ...intent, target: member.member.ref + '@7' }).items[0].status, 'stale_input');
  assert.equal(preview('stale-stable-member', { ...intent, target: member.member.id + '@7' }).items[0].status, 'stale_input');
  assert.equal(preview('wrong-owner', { ...intent, target: other.ref + '/' + publishedClaim.id }).items[0].status, 'stale_input');
  assert.equal(preview('foreign-work-item', { ...intent, target: member.member.ref, item: seeded.item }).items[0].status, 'denied');
  const missing = preview('old-proof', { ...intent, target: member.member.ref, basis: [oldProof] }).items[0];
  assert.equal(missing.status, 'needs_evidence');
  assert.match(missing.reason, /写入依据/u);
  const aliases = preview('same-member', intent, { ...intent, id: 'alternate', target: member.member.ref, text: neighbor });
  assert.deepEqual(aliases.items.map(row => row.status), ['contradiction', 'contradiction']);
  assert.deepEqual(aliases.delta, []);
  assert.equal(maintenance.review().writeRevision, at);

  const saved = request(run, maintenance.task, at, 'apply-formal', [{ ...intent, target: member.member.ref }], 'apply');
  assert.equal(saved.items[0].status, 'saved', JSON.stringify(saved.items));
  const changed = saved.changes.modified.find(row => row.id === record.id);
  assert.ok(changed);
  assert.deepEqual(new Set(changed.after.claims.map(row => row.text)), new Set([corrected, neighbor]));
  assert.deepEqual(changed.after.claims.find(row => row.text === neighbor), changed.before.claims.find(row => row.text === neighbor));
  const replayed = request(run, maintenance.task, at, 'apply-formal', [{ ...intent, target: member.member.ref }], 'apply');
  assert.equal(replayed.replay, true);
  assert.deepEqual(replayed.items, saved.items);
  const next = maintenance.review().writeRevision;
  assert.notEqual(next, at);
  const changedTarget = request(run, maintenance.task, next, 'changed-target', [{ ...intent, target: member.member.ref }]);
  assert.equal(changedTarget.items[0].status, 'stale_input');
  assert.match(changedTarget.items[0].reason, /本次候选/u);
  const raced = preview('old-write-revision', { ...intent, target: member.member.ref });
  assert.equal(raced.items[0].status, 'stale_input');
  assert.equal(sandbox.git('rev-parse', 'HEAD'), published);

  await t.test('reuse aliases and direct names for the same record conflict across groups', () => {
    const editing = task(run, '核对展签登记的显示名');
    const basis = [editing.read().evidence];
    const at = editing.review().writeRevision;
    const rename = { id: 'first', group: 'first-group', op: 'rename', item: editing.item,
      target: record.ref, name: '展签交接登记', basis };
    const single = request(run, editing.task, at, 'locate-object', [rename]);
    const objectShort = single.items[0]?.ref;
    assert.equal(single.items[0].status, 'preview');
    assert.ok(objectShort && objectShort !== record.ref);
    const edits = [
      { id: 'reuse', group: rename.group, op: 'object', item: editing.item, target: record.ref, basis },
      { ...rename, target: '@reuse' },
      { ...rename, id: 'second', group: 'second-group', target: objectShort, name: '展签流转登记' },
    ];
    for (const mode of ['preview', 'apply']) {
      const result = request(run, editing.task, at, 'alias-conflict-' + mode, edits, mode);
      assert.deepEqual(result.items.filter(row => row.id !== 'reuse').map(row => row.status), ['contradiction', 'contradiction'],
        JSON.stringify(result.items));
      assert.deepEqual(result.delta, []);
    }
  });

  await t.test('overlapping writes from different work items reject only the shared formal target', async () => {
    const { productionRuntime } = await load(w, 'api/production-runtime');
    const { workspaceContext } = await load(w, 'app/production/workspace');
    const { loadWriteScope } = await load(w, 'app/production/tasks');
    const { beginWrite, completeWrite } = await load(w, 'app/production/write-service');
    const runtime = productionRuntime(w);
    const store = runtime.production.state.write;
    const leftRef = member.member.ref;
    const neighborId = publishedRecord.record.claims.find(row => row.text === neighbor).id;
    const [neighborMember] = reader('fetch', { refs: [record.id + '/' + neighborId], projection: 'clause' }).items;
    assert.equal(neighborMember.clause.text, neighbor);

    function race(goal, rightMember) {
      const editing = task(run, goal);
      const second = editing.items.find(row => row.item !== editing.item)?.item;
      assert.ok(second, JSON.stringify(editing.items));
      const leftBasis = [editing.read().evidence];
      const rightBasis = [editing.read(second, 'return.md').evidence];
      assert.notDeepEqual(leftBasis, rightBasis);
      const at = editing.review().writeRevision;
      const page = run(['review', editing.task, '--section', '/writeReferences', '--page-size', '100']);
      const rightShort = page.review.records.find(({ value }) => value.kind === 'claim' && value.name === rightMember.clause.text)?.value.ref;
      assert.ok(rightShort);
      const intent = (id, item, target, text, basis) => ({ id, op: 'replace', item, target, text, basis });
      const left = intent('left', editing.item, leftRef, corrected, leftBasis);
      const right = intent('right', second, rightShort, '交接时需再次核对已有编号。', rightBasis);
      for (const edit of [left, right]) {
        const preview = request(run, editing.task, at, 'ready-' + edit.id, [edit]);
        assert.equal(preview.items[0].status, 'preview', JSON.stringify(preview.items));
      }
      const scope = items => loadWriteScope(workspaceContext(runtime), editing.task, items);
      const body = edit => ({ request: edit.id, at, mode: 'apply', intents: [edit] });
      let first;
      const interleaved = { ...store, commit(batch) {
        // The right-hand request has compiled and reached commit. Run the other real write before that transaction starts.
        first = completeWrite(beginWrite(store, scope, body(left)), scope);
        return store.commit(batch);
      } };
      const last = completeWrite(beginWrite(interleaved, scope, body(right)), scope);
      const replay = completeWrite(beginWrite(store, scope, body(right)), scope);
      assert.equal(replay.replay, true);
      assert.deepEqual(replay.items, last.items);
      assert.equal(first?.items[0].status, 'saved');
      return { last, editing, right };
    }

    const shared = race('两个工作项同时订正展签颜色条件', member);
    assert.equal(shared.last.items[0].status, 'stale_input', JSON.stringify(shared.last.items));
    const currentAt = shared.editing.review().writeRevision;
    const sequential = request(run, shared.editing.task, currentAt, 'sequential', [shared.right]);
    assert.ok(['stale_input', 'needs_evidence'].includes(sequential.items[0].status), JSON.stringify(sequential.items));
    const sequentialApply = request(run, shared.editing.task, currentAt, 'sequential-apply', [shared.right], 'apply');
    assert.equal(sequentialApply.items[0].status, sequential.items[0].status);
    const independent = race('两个工作项分别订正登记与归还', neighborMember);
    assert.equal(independent.last.items[0].status, 'saved', JSON.stringify(independent.last.items));
    const afterParallel = independent.last.changes.modified.find(row => row.id === record.id)?.after;
    assert.deepEqual(new Set(afterParallel?.claims.map(row => row.text)), new Set([corrected, independent.right.text]));
  });
});
