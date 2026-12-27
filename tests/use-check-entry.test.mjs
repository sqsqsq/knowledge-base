import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial, document } from './fixtures/try-read.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kb-use-check-entry-'));
after(() => rmSync(temp, { force: true, recursive: true }));
const zip = packageWorkspace(temp);
const kit = (fixture, name) => import(pathToFileURL(join(fixture.w, 'kit', name + '.mjs')));

function checks(root, task) {
  const db = new DatabaseSync(join(root, '.kb', 'tasks.sqlite'), { readOnly: true });
  try {
    return db.prepare("SELECT count(*) AS count FROM trial_records WHERE task=? AND kind='check'").get(task).count;
  } finally {
    db.close();
  }
}

test('a live source note carries an original location without borrowing a saved cursor', () => {
  const fixture = createTrial(join(temp, 'transient'), zip);
  const start = fixture.init();
  const at = start.useCheck.at;
  const count = checks(fixture.w, start.task);
  const raw = fixture.observation(start, 'office', '1-2');
  assert.equal(raw.result, 'ok');
  assert.ok(raw.useCheck.items.some(item => item.position?.source && item.position?.path), JSON.stringify(raw.useCheck));
  assert.ok(raw.useCheck.next.some(step => step.kind === 'read'));
  assert.equal(raw.useCheck.at, undefined);
  assert.equal(raw.useCheck.nextCursor, undefined);
  assert.equal(raw.useCheck.more, false);
  assert.equal(raw.useCheck.counts.remaining, null);
  assert.equal(fixture.run(['review', start.task, '--summary']).useCheck.at, at);
  assert.equal(checks(fixture.w, start.task), count);

  for (const input of ['', '{broken', Buffer.from([0xc3, 0x28])]) {
    const reply = spawnSync(process.execPath, [join(fixture.w, 'kit', 'cli', 'kb.mjs'), fixture.w,
      'try-read', start.task, '--check', '--request-file', '-', '--json'], { input, encoding: 'utf8' });
    assert.ifError(reply.error);
    assert.equal(reply.status, 2, reply.stdout + reply.stderr);
    assert.equal(JSON.parse(reply.stdout).result, 'invalid_arguments');
  }
  assert.equal(checks(fixture.w, start.task), count);
});

test('an accepted legacy submission with its first business statement automatically reads the original question', () => {
  const fixture = createTrial(join(temp, 'first-legacy-candidate'), zip);
  const start = fixture.init();
  const original = fixture.observation(start, 'office', '2-2');
  const claims = [document('设备领用交付记录', '自助柜完成交付时生成电子签收记录。', original.evidence)];
  const saved = fixture.submit(start, original, claims);
  assert.equal(saved.result, 'accepted');
  assert.equal(saved.useCheck.subject, 'candidate');
  const page = fixture.run(['try-read', start.task, '--check', '--section', '/items']);
  const first = page.review.records.map(row => row.value).find(row => row.after?.route === 'natural');
  assert.equal(first?.observation, 'present', JSON.stringify(page.review));
  assert.ok(first.refs.length > 0);
  const persisted = checks(fixture.w, start.task);
  const replay = fixture.submit(start, original, claims);
  assert.equal(replay.replay, true);
  assert.equal(replay.useCheck.at, saved.useCheck.at);
  assert.equal(checks(fixture.w, start.task), persisted);
});

test('an inventory-only state addition to an existing knowledge object triggers the original question check', async () => {
  const fixture = createTrial(join(temp, 'inventory-only-state'), zip);
  const { renderRecord } = await kit(fixture, 'knowledge/format');
  const record = { id: 'cap.delivery', type: 'Capability', name: '设备领用交付', evidence: [] };
  mkdirSync(join(fixture.k, 'kb'));
  writeFileSync(join(fixture.k, 'kb', 'cap.delivery.md'), renderRecord(record));
  fixture.git('add', '--', 'kb');
  fixture.git('commit', '-qm', 'Existing synthetic delivery object');

  const start = fixture.init();
  const observed = fixture.observation(start, 'office', '2-2');
  const count = checks(fixture.w, start.task);
  const saved = fixture.run(['submit', start.task, '--item', start.next.item, '--file', '-'], {
    workspace: start.workspace, task: start.task, item: start.next.item, input: observed.input, revision: observed.revision,
    inventory: [{ id: 'read.state', kind: 'state', by: 'read', owner: record.id, values: ['已签收'], evidence: [observed.evidence] }],
  });
  assert.equal(saved.result, 'accepted');
  assert.equal(saved.revision, 1);
  const reviewed = fixture.run(['review', start.task]);
  const updated = reviewed.changes.modified.find(change => change.id === record.id);
  assert.ok(updated?.after.states.some(state => state.id === '已签收'));
  assert.equal(saved.useCheck?.subject, 'candidate');
  const details = fixture.run(['try-read', start.task, '--check', '--section', '/items']);
  const first = details.review.records.map(row => row.value).find(row => row.after?.route === 'natural');
  assert.equal(first?.observation, 'present');
  assert.equal(checks(fixture.w, start.task), count + 1);
});

test('a check with no body advances the saved source cursor once and then reuses the exhausted result', () => {
  const fixture = createTrial(join(temp, 'continue'), zip);
  const start = fixture.init();
  assert.ok(start.useCheck.nextCursor);
  const count = checks(fixture.w, start.task);
  const args = ['try-read', start.task, '--check'];
  const continued = fixture.run(args);
  assert.equal(continued.useCheck.at, start.useCheck.at);
  assert.notEqual(continued.useCheck.nextCursor, start.useCheck.nextCursor);
  assert.equal(continued.useCheck.nextCursor, undefined);
  assert.equal(continued.useCheck.counts.remaining, 0);
  assert.equal(checks(fixture.w, start.task), count + 1);
  const page = fixture.run([...args, '--section', '/items']);
  const paths = page.review.records.flatMap(row => row.value.position?.path ?? []);
  assert.ok(paths.includes('office.txt') && paths.includes('restricted.txt'), JSON.stringify(paths));
  assert.deepEqual(fixture.run(args).useCheck, continued.useCheck);
  assert.equal(checks(fixture.w, start.task), count + 1);
});

test('a new write replays the same-scope ordinary trial question without requiring --check', async () => {
  const fixture = createTrial(join(temp, 'ordinary-before-write'), zip);
  const { renderRecord } = await kit(fixture, 'knowledge/format');
  const record = { id: 'cap.delivery', type: 'Capability', name: '设备领用交付', evidence: [],
    identity: { namespace: 'entry-test', key: 'delivery', period: '1' } };
  mkdirSync(join(fixture.k, 'kb'));
  writeFileSync(join(fixture.k, 'kb', 'cap.delivery.md'), renderRecord(record));
  fixture.git('add', '--', 'kb');
  fixture.git('commit', '-qm', 'Synthetic delivery baseline');
  const start = fixture.init();
  const observed = fixture.observation(start, 'office', '2-2');
  const question = { id: 'ordinary-delivery-check', question: '设备领用交付怎样记录？', role: '交付人员',
    purpose: 'explain', inputs: { '本班在场': true } };
  const old = fixture.trial(start, { op: 'ask', requestId: 'ordinary-before-write', questions: [question] });
  assert.equal(old.status, 'ok');
  const review = fixture.run(['review', start.task, '--summary']);
  const target = review.writeReferences.find(reference => reference.name === record.name)?.ref;
  assert.ok(target, JSON.stringify(review.writeReferences));
  const written = fixture.run(['write', start.task, '--request-file', '-', '--summary'], [
    'request: retain-ordinary-question', 'at: ' + review.writeRevision, 'mode: apply', '## statement claim',
    'item: ' + start.next.item, 'target: ' + target, 'scope: 交付', 'kind: observation',
    'text: 自助柜完成交付时生成电子签收记录。', 'basis: ' + observed.evidence,
  ].join('\n'));
  assert.equal(written.result, 'saved', JSON.stringify(written));
  const details = fixture.run(['try-read', start.task, '--check', '--section', '/items']);
  const replay = details.review.records.map(row => row.value).find(row => row.questionId === question.id);
  assert.ok(replay, JSON.stringify(details));
  assert.deepEqual(replay.input, question.inputs);
  assert.notEqual(replay.after.view, old.revision);
  assert.equal(replay.after.route, 'diagnostic');
});

test('managed feedback only reports an actual reading for the authorized matching use and input', async () => {
  const fixture = createTrial(join(temp, 'feedback'), zip);
  const { renderRecord } = await kit(fixture, 'knowledge/format');
  const { assembleManagedWorkspace } = await kit(fixture, 'api/managed-workspace');
  const evidence = 'evidence.check';
  const controls = 'object.delivery';
  const use = 'object.self-service';
  const event = '核对';
  const stage = '登记';
  const pages = [{ id: evidence, type: 'Evidence', name: '原始登记', evidence: [],
    source: 'synthetic', version: '1', location: '原始记录' },
  { id: controls, type: 'Capability', name: '设备领用交付', evidence: [evidence] },
  { id: use, type: 'Scenario', name: '自助柜交付', evidence: [evidence],
    links: [{ id: 'delivery', rel: 'uses', to: controls, kind: 'observation', scope: '交付', evidence: [evidence] }] },
  { id: 'rule.receipt', type: 'BusinessRule', name: '设备领用交付记录', evidence: [evidence], controls, applies_to: [use],
    claims: [{ id: 'keep', kind: 'observation', text: '设备领用时保留电子记录。', label: '交付记录', scope: '交付',
      event, stage, when: { '有效': true }, effect: { returns: '已登记' }, evidence: [evidence] }] }];
  mkdirSync(join(fixture.k, 'kb'));
  for (const page of pages) writeFileSync(join(fixture.k, 'kb', page.id + '.md'), renderRecord(page));
  fixture.git('add', '--', 'kb');
  fixture.git('commit', '-qm', 'Synthetic approvals for use-check');
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  let grants = true;
  let entries = [];
  const managed = assembleManagedWorkspace(fixture.w, {
    version: 'entry-feedback',
    useFeedback: { version: 'fixture-register', read({ refs, pageSize, cursor }) {
      const relevant = entries.filter(row => !refs || refs.includes(row.id));
      const offset = Number(cursor ?? 0);
      const end = Math.min(offset + pageSize, relevant.length);
      return { coverage: end < relevant.length ? 'more' : 'complete', items: relevant.slice(offset, end),
        ...(end < relevant.length ? { nextCursor: String(end) } : {}) };
    } },
  }, { select: inactive, recheck: inactive }, {
    conventionWorkspaceV: 1,
    grant: (_pin, operation) => grants || operation === 'investigate' ? { actor: 'author', scope: 'visible' } : undefined,
  });
  const start = await fixture.initManaged(managed);
  const { task } = start;
  const trialQuestion = { id: 'receipt-question', question: '设备领用交付怎样记录？', role: '交付核对者',
    purpose: 'explain', inputs: { '有效': true } };
  const raw = await managed.run(['try-read', task, '--request-file', '-'], JSON.stringify({
    op: 'ask', requestId: 'ordinary', questions: [trialQuestion],
  }));
  assert.ok(raw.revision);
  const bound = {
    version: raw.revision, item: start.next.item, question: trialQuestion, input: trialQuestion.inputs,
    point: { controls, use, event, stage }, location: '返回值', coverage: 'complete',
    projection: { slot: 'returns', state: 'present', value: '已登记' },
  };
  entries = [
    ...Array.from({ length: 16 }, (_, index) => ({ id: 'prior-' + index, item: start.next.item })),
    { ...bound, id: 'observed', receipt: 'actual-ok' },
    { ...bound, id: 'no-receipt' },
    { ...bound, id: 'wrong-input', receipt: 'wrong-input', input: { '有效': false } },
    { ...bound, id: 'wrong-use', receipt: 'wrong-use', point: { ...bound.point, use: 'unregistered' } },
    { ...bound, id: 'foreign', receipt: 'foreign', item: 'foreign' },
  ];
  const old = start.useCheck.at;
  const checked = await managed.run(['try-read', task, '--check', '--request-file', '-'], JSON.stringify({
    requestId: 'receipts', at: old, questions: [trialQuestion],
  }));
  assert.equal(checked.result, 'ok');
  assert.ok(checked.useCheck.nextCursor);
  const continued = await managed.run(['try-read', task, '--check']);
  assert.equal(continued.useCheck.nextCursor, undefined);
  const page = await managed.run(['try-read', task, '--check', '--section', '/items']);
  const actual = page.review.records.map(row => row.value).filter(row => row.basis === 'actual');
  assert.deepEqual(actual.map(row => row.refs), [['actual-ok']]);

  grants = false;
  const denied = await managed.run(['status', task]);
  assert.equal(denied.useCheck.coverage, 'denied');
  assert.equal(denied.useCheck.items, undefined);
  assert.equal(denied.useCheck.counts, undefined);
  await assert.rejects(managed.run(['try-read', task, '--check', '--section', '/items']), { result: 'out_of_scope' });
});
