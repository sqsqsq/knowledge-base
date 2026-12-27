import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial, document, ask } from './fixtures/try-read.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-use-check-previous-'));
after(() => rmSync(root, { recursive: true, force: true }));
const zip = packageWorkspace(root);

const probe = { id: 'previous-native-input', question: '设备领用交付怎样记录？', role: '交付核对者',
  purpose: 'explain', inputs: { '有效': true } };
const isolated = { ...probe, id: 'private-reader-question', role: '独立阅读者' };
const privateAnswer = '仅在隔离首答保留的判断';
const goal = '调查设备领用，并说明交付和恢复';
const newTitle = '自助柜设备领用交付附记';
const member = 'rule.handoff/registered';

function seed(fixture, renderRecord) {
  const evidence = 'evidence.registered';
  const controls = 'object.handoff';
  const use = 'object.pickup';
  const records = [
    { id: evidence, type: 'Evidence', name: '交付原始登记', evidence: [],
      source: 'synthetic', version: '1', location: '交付原始登记' },
    { id: controls, type: 'Capability', name: '设备领用交付', evidence: [evidence] },
    { id: use, type: 'Scenario', name: '自助柜交付', evidence: [evidence],
      links: [{ id: 'delivery', rel: 'uses', to: controls, kind: 'observation', scope: '交付', evidence: [evidence] }] },
    { id: 'rule.handoff', type: 'BusinessRule', name: '设备领用交付记录', evidence: [evidence], controls, applies_to: [use],
      claims: [{ id: 'registered', kind: 'observation', text: '设备领用交付完成时保留电子记录。', label: '交付记录', scope: '交付',
        event: '核对', stage: '登记', when: { '有效': true }, effect: { returns: '已登记' }, evidence: [evidence] }] },
  ];
  mkdirSync(join(fixture.k, 'kb'));
  for (const record of records) writeFileSync(join(fixture.k, 'kb', record.id + '.md'), renderRecord(record));
  fixture.git('add', '--', 'kb');
  fixture.git('commit', '-qm', 'Adopt initial synthetic handoff record');
}

async function details(api, task) {
  const inspected = [];
  let cursor;
  do {
    const page = await api.run(['try-read', task, '--check', '--section', '/items', ...(cursor ? ['--cursor', cursor] : [])]);
    assert.equal(page.result, 'ok', JSON.stringify(page));
    inspected.push(...page.review.records.map(row => row.value));
    cursor = page.review.nextCursor;
  } while (cursor);
  return inspected;
}

function judgmentState(reply) {
  const selected = reply.results[0].findings.flatMap(row => row.judgment?.findings ?? [])
    .filter(finding => finding.rule.id === member).map(finding => finding.state);
  return [...new Set(selected)];
}

test('a predecessor transfers only its authorized question and re-reads the current formal view before and after adoption', async t => {
  const fixture = createTrial(join(root, 'previous'), zip);
  const { renderRecord } = await import(pathToFileURL(join(fixture.w, 'kit/knowledge/format.mjs')).href);
  seed(fixture, renderRecord);
  writeFileSync(join(fixture.publicRoot, 'office.txt'), '# ' + newTitle + '\n\n现行条款 1　' +
    newTitle + '用于登记电子交付回执。\n');
  let revoked;
  const api = await fixture.managed({
    conventionWorkspaceV: 1,
    grant(pin, operation) {
      if (pin.task !== revoked || operation !== 'review') return { actor: 'fixture-author', scope: 'visible-fixture' };
    },
    tryRead: { reader(_pin, session) {
      if (session === 'independent') return { actor: 'fixture-reader', scope: 'isolated', disclose: () => true };
    } },
  }, () => false);
  const git = (...args) => fixture.git(...args).toString('utf8').trim();
  const beforeCommit = git('rev-parse', 'HEAD');
  const first = await fixture.initManaged(api);
  assert.equal(first.useCheck.subject, 'baseline');
  const withQuestion = await api.run(['try-read', first.task, '--check', '--request-file', '-'], JSON.stringify({
    requestId: 'save-native-question', at: first.useCheck.at, questions: [probe],
  }));
  assert.equal(withQuestion.result, 'ok', JSON.stringify(withQuestion));
  const stored = (await details(api, first.task)).find(item => item.questionId === probe.id);
  assert.ok(stored?.refs.some(ref => ref.endsWith('/' + member)), JSON.stringify(stored));
  const reader = api.bindTryRead({ task: first.task, session: 'independent', questions: [isolated] });
  const privateRead = await reader.run(ask('private-read', [isolated]));
  assert.equal(privateRead.independence, 'host_bound');
  const ref = privateRead.results[0].materials[0].member.ref;
  const privateSaved = await reader.run({ op: 'answer', requestId: 'private-save', questionId: isolated.id,
    revision: privateRead.revision, answer: privateAnswer, refs: [ref], unresolved: [] });
  assert.equal(privateSaved.results[0].result, 'saved');

  const successor = () => api.run(['build', '--source', 'office', '--source', 'restricted', '--previous', first.task,
    '--goal-file', '-'], goal);

  async function recheck(next, oldView, subject = 'baseline') {
    assert.equal(next.useCheck.subject, subject, JSON.stringify(next.useCheck));
    const items = await details(api, next.task);
    assert.ok(!JSON.stringify(items).includes(privateAnswer));
    assert.ok(!items.some(item => item.questionId === isolated.id));
    const actual = items.find(item => item.questionId === probe.id);
    assert.ok(actual, JSON.stringify({ task: next.task, summary: next.useCheck, questionIds: items.map(item => item.questionId).filter(Boolean) }));
    assert.equal(actual.after.route, 'diagnostic');
    const fresh = await api.run(['try-read', next.task, '--request-file', '-'], JSON.stringify(ask('typed-control', [probe])));
    const withoutInput = { ...probe, id: 'no-input-control' };
    delete withoutInput.inputs;
    const unknown = await api.run(['try-read', next.task, '--request-file', '-'],
      JSON.stringify(ask('no-input-control', [withoutInput])));
    assert.deepEqual(judgmentState(fresh), ['hit']);
    assert.deepEqual(judgmentState(unknown), ['unknown']);
    assert.equal(actual.after.view, fresh.revision);
    assert.deepEqual(actual.after.gaps, fresh.results[0].gaps);
    assert.notDeepEqual(actual.after.gaps, unknown.results[0].gaps);
    assert.ok(actual.refs.includes(fresh.revision + '/' + member));
    if (oldView) {
      assert.notEqual(actual.after.view, oldView);
      assert.ok(actual.refs.every(ref => !ref.startsWith(oldView + '/')));
      assert.ok(JSON.stringify(fresh).includes(newTitle), JSON.stringify(fresh.results[0].materials));
    }
    return actual.after.view;
  }

  const unchanged = await successor();
  assert.notEqual(unchanged.task, first.task);
  assert.equal(git('rev-parse', 'HEAD'), beforeCommit);
  let oldView;
  await t.test('unchanged K reuses the diagnostic question and its native input', async () => {
    oldView = await recheck(unchanged);
  });

  const otherWork = first.items.find(work => work.investigation?.source === 'office' && work.investigation.path === 'office.txt');
  assert.ok(otherWork && otherWork.item !== first.next.item, JSON.stringify(first.items));
  const basis = await api.run(['read', first.task, '--item', otherWork.item, '--source', 'office', '--path', 'office.txt', '--lines', '3-3']);
  assert.equal(basis.result, 'ok');
  const written = await api.run(['submit', first.task, '--item', otherWork.item, '--file', '-'], JSON.stringify({
    workspace: first.workspace, task: first.task, item: otherWork.item, input: basis.input, revision: basis.revision,
    claims: [document(newTitle, newTitle + '用于登记电子交付回执。', basis.evidence)],
  }));
  assert.equal(written.revision, 1, JSON.stringify(written));
  await t.test('the first use of a non-root work item re-reads the authorized question on the new candidate', async () => {
    await recheck({ ...written, task: first.task }, stored.after.view, 'candidate');
  });
  const prepared = await api.run(['prepare', first.task]);
  assert.equal(prepared.result, 'prepared', JSON.stringify(prepared));
  const checked = await api.beforeMerge(first.task, prepared.key);
  assert.equal(checked.base, beforeCommit);
  const patch = join(fixture.w, checked.patch);
  git('apply', '--check', patch);
  git('apply', patch);
  git('add', '--', 'kb');
  git('commit', '-qm', 'Adopt the reviewed synthetic handoff note');
  const approvedCommit = git('rev-parse', 'HEAD');
  assert.notEqual(approvedCommit, beforeCommit);
  assert.equal(git('rev-parse', 'HEAD^'), beforeCommit);

  const adopted = await successor();
  await t.test('the same predecessor re-reads the newly adopted K without copying its first answer', async () => {
    await recheck(adopted, oldView ?? stored.after.view);
  });

  revoked = first.task;
  const restricted = await successor();
  await t.test('revoking only access to the predecessor does not transfer its questions or answer', async () => {
    assert.equal(restricted.useCheck.subject, 'baseline', JSON.stringify(restricted.useCheck));
    const items = await details(api, restricted.task);
    assert.ok(items.some(item => item.after?.route === 'natural'), JSON.stringify(items));
    assert.ok(!items.some(item => item.questionId === probe.id || item.questionId === isolated.id), JSON.stringify(items));
    const limit = items.find(item => item.kind === 'task' && item.coverage === 'limited' &&
      item.observation === 'unobserved' && item.summary.includes('前驱题面'));
    assert.ok(limit, JSON.stringify(items));
    assert.deepEqual(limit.refs, []);
    assert.ok(!JSON.stringify(items).includes(privateAnswer));
  });
});
