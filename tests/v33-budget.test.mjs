import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial, document } from './fixtures/try-read.mjs';

const budget = 2 * 1024 * 1024;
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const control = 'object.delivery-budget';
const use = 'object.pickup-budget';
const source = 'evidence.delivery-budget';
const event = '登记交付';
const stage = '核对凭单';
const zones = Array.from({ length: 48 }, (_, i) => '值班区' + String(i + 1).padStart(2, '0'));
const prompt = '设备领用交付怎样核对凭单？请说明本区对应的登记和留档。';
const parent = realpathSync(tmpdir());
const base = mkdtempSync(join(parent, 'kb-v33-budget-'));
after(() => {
  assert.equal(dirname(realpathSync(base)), parent);
  rmSync(base, { recursive: true, force: true });
});
let fixturePromise;
let workspaceArchive;
const archive = () => workspaceArchive ??= packageWorkspace(base);

async function wideFixture() {
  const fixture = createTrial(join(base, 'wide'), archive());
  const load = name => import(pathToFileURL(join(fixture.w, 'kit', name + '.mjs')).href);
  const { renderRecord } = await load('knowledge/format');
  mkdirSync(join(fixture.k, 'kb'));
  const records = [
    { id: source, type: 'Evidence', name: '设备交付核验记录', evidence: [],
      source: 'synthetic-register', version: 'fixture/1', location: '值班区登记页' },
    { id: control, type: 'Capability', name: '设备领用交付', evidence: [source] },
    { id: use, type: 'Scenario', name: '自助柜办理交付', evidence: [source],
      links: [{ id: 'use-delivery', rel: 'uses', to: control, kind: 'observation', scope: '值班交付', evidence: [source] }] },
    ...zones.map((zone, i) => ({
      id: 'rule.delivery.' + String(i + 1).padStart(2, '0'),
      type: 'BusinessRule', name: zone + '设备领用交付记录', controls: control, applies_to: [use],
      evidence: [source], claims: [{
        id: 'receipt', label: zone + '交付凭单', event, stage, kind: 'observation', scope: '值班交付',
        text: zone + '在当前凭单上登记接收人、到件时间和设备编号。换柜取件时将原接收栏与当前台账一起核对。' +
          '附件跟随本次交付编号留存，班组实收由接班岗位另行登记。',
        when: { '值班区': zone }, effect: { returns: '已留单', '登记处': zone + '交付台' }, evidence: [source],
      }],
    })),
  ];
  for (const row of records) writeFileSync(join(fixture.k, 'kb', row.id + '.md'), renderRecord(row));
  fixture.git('add', '--', 'kb');
  fixture.git('commit', '-qm', 'Synthetic delivery rules');
  for (let i = 0; i < 12; i++) {
    writeFileSync(join(fixture.privateRoot, 'room-' + i + '.md'),
      '# 布展巡检\n无关布展原件' + i + '。请核灯架编号与展室画框位置。\n');
  }
  return { ...fixture, load };
}

function fixtureForBudget() {
  return fixturePromise ??= wideFixture();
}

const ask = (id, questions, revision) => ({
  op: 'ask', requestId: id, questions, ...(revision ? { revision } : {}),
});
const question = (id, phrase, inputs) => ({
  id, question: phrase, role: '交付人员', purpose: 'explain', ...(inputs ? { inputs } : {}),
});
const budgetQuestions = () => [
  question('first-endpoint', prompt, { '值班区': zones[0] }),
  ...Array.from({ length: 14 }, (_, i) => question('unmatched-' + i, 'πλξφ')),
  question('last-endpoint', prompt, { '值班区': zones.at(-1) }),
];
const hits = row => row.findings.flatMap(item => item.judgment?.findings ?? [])
  .filter(finding => finding.state === 'hit' && finding.rule.controls === control);
const meanings = row => ({
  status: row.status, gaps: row.gaps,
  members: row.materials.map(item => item.member.ref),
  judgments: row.findings.flatMap(item => item.judgment?.findings ?? [])
    .map(finding => [finding.rule.id, finding.state, finding.different, finding.missing, finding.slots]),
});

test('a sixteen-question read can recover clipped questions on the same revision', async t => {
  const fixture = await fixtureForBudget();
  const task = fixture.init().task;
  assert.ok(task);
  const { assembleManagedWorkspace } = await fixture.load('api/managed-workspace');
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  let granted = true;
  const host = assembleManagedWorkspace(fixture.w, undefined, { select: inactive, recheck: inactive }, {
    conventionWorkspaceV: 1,
    grant: (_pin, action) => action === 'review' ? { actor: 'local-reviewer', scope: 'budget-local' } : undefined,
    tryRead: { reader: () => granted ? { actor: 'local-reader', scope: 'delivery-only',
      disclose: entry => entry.evidence?.source !== 'restricted' } : undefined },
  });
  const edge = zones.at(-1);
  const questions = budgetQuestions();
  const reader = host.bindTryRead({ task, session: 'delivery-budget', questions });
  const first = await reader.run(ask('sixteen', questions));
  assert.equal(first.independence, 'host_bound');
  assert.equal(first.results.length, 16);
  assert.ok(bytes(first) <= budget);
  const clipped = first.results.filter(row => row.gaps.some(gap => gap.includes('超过响应预算')));
  assert.deepEqual(clipped.map(row => row.questionId), ['first-endpoint', 'last-endpoint'],
    'the real fixture must exercise a mixed clipped and fully returned batch');
  for (const light of first.results.slice(1, -1)) {
    assert.equal(light.status, 'no_match');
    assert.equal(light.materials.length, 0);
  }
  const retry = questions.filter(q => clipped.some(row => row.questionId === q.id));
  const split = await reader.run(ask('retry-only-clipped', retry, first.revision));
  assert.equal(split.revision, first.revision);
  assert.ok(bytes(split) <= budget);
  assert.deepEqual(split.results.map(row => row.questionId), retry.map(q => q.id));
  t.diagnostic('16-question reply: ' + bytes(first) + ' bytes; 2 recovered replies: ' + bytes(split) + ' bytes');
  for (const [i, original] of retry.entries()) {
    const single = await reader.run(ask('single-' + i, [original], first.revision));
    const row = split.results[i];
    assert.ok(bytes(row) > budget / 16, 'this question must exceed its sixteen-way allocation');
    assert.deepEqual(meanings(row), meanings(single.results[0]), 'splitting must preserve the actual normal reading');
    const matchingRules = hits(row);
    assert.equal(matchingRules.length, 1);
    assert.equal(matchingRules[0].slots.returns, '已留单');
    assert.equal(matchingRules[0].slots['登记处'], original.inputs['值班区'] + '交付台');
  }
  const tail = split.results.at(-1).findings.find(item => item.rule?.effect?.['登记处'] === edge + '交付台')?.rule;
  assert.ok(tail?.ref, 'the last distinct outcome must be traceable after retry');
  const detail = { op: 'read', requestId: 'fetch-tail', revision: first.revision, questionId: 'last-endpoint',
    query: { op: 'fetch', projection: 'clause', refs: [tail.ref] } };
  assert.equal((await reader.run(detail)).results[0].items[0].member.ref, tail.ref);
  assert.equal((await reader.run(ask('wrong-version', retry, 'another-view'))).status, 'version_mismatch');
  granted = false;
  const denied = await reader.run(ask('denied-retry', retry, first.revision));
  assert.equal(denied.status, 'denied');
  assert.equal(denied.revision, null);
  assert.ok(denied.results.every(row => row.materials === undefined && row.findings === undefined));
});

function storedKinds(workspace, task) {
  const db = new DatabaseSync(join(workspace, '.kb', 'tasks.sqlite'), { readOnly: true });
  try {
    if (!db.prepare("SELECT name FROM sqlite_schema WHERE name = 'trial_records'").get()) return {};
    return Object.fromEntries(db.prepare('SELECT kind, count(*) AS n FROM trial_records WHERE task = ? GROUP BY kind')
      .all(task).map(({ kind, n }) => [kind, n]));
  } finally {
    db.close();
  }
}

test('author checks preserve a long original goal and keep explicit sixteen-question responses bounded', async t => {
  const fixture = await fixtureForBudget();
  const goal = [prompt, ...zones.map(area =>
    area + '需要按本班的登记原件核对设备号、接收时间、交付凭单、附件登记和柜号。若有换柜、跨班接收、离线记账或同号附件，' +
    '按该值班区分别保留核对范围。请记录未取得的接班签收和对应台账，并把仍需确认的一项交给能补原件的岗位。')].join('\n');
  assert.ok(goal.length > 4096, 'the fixture must exceed the normal single-question limit');
  const ready = fixture.run(['build', '--source', 'office', '--source', 'restricted', '--goal-file', '-'], goal);
  assert.ok(ready.task);
  assert.equal(ready.next?.question, goal, 'preserve the actual task question across the response boundary');
  const summary = ready.useCheck;
  assert.ok(summary, 'the ordinary build of a readable baseline must expose the actual author check or its limit');
  assert.equal(summary.subject, 'baseline');
  assert.match(summary.at, /^[a-f0-9]{64}$/);
  assert.notEqual(summary.coverage, 'complete', 'an unobserved natural question must not be marked complete');
  assert.ok(bytes(summary) <= 32 * 1024, 'the automatic response must remain bounded');
  const kinds = storedKinds(fixture.w, ready.task);
  assert.equal(kinds.question, undefined);
  assert.equal(kinds.answer, undefined);
  const review = fixture.run(['review', ready.task, '--summary']);
  assert.equal(review.useCheck?.at, summary.at);
  const details = fixture.run(['try-read', ready.task, '--check', '--section', '/items', '--page-size', '1']);
  assert.equal(details.review?.section, '/items');
  assert.deepEqual(storedKinds(fixture.w, ready.task), kinds, 'checking progress and paging must not start a new batch');

  const questions = budgetQuestions();
  const explicit = fixture.run(['try-read', ready.task, '--check', '--request-file', '-'], {
    requestId: 'budget-diagnostics', at: summary.at, questions,
  });
  assert.equal(explicit.result, 'ok');
  assert.ok(explicit.useCheck);
  assert.ok(bytes(explicit.useCheck) <= 32 * 1024);
  const checked = storedKinds(fixture.w, ready.task);
  assert.equal(checked.question, undefined);
  assert.equal(checked.answer, undefined);
  const facts = reviewItems(fixture.run, ready.task);
  const readbacks = facts.filter(fact => fact?.kind === 'readback' && fact.basis === 'author_check');
  assert.deepEqual(readbacks.map(fact => fact.questionId).sort(), questions.map(q => q.id).sort());
  for (const id of ['first-endpoint', 'last-endpoint']) {
    const fact = readbacks.find(row => row.questionId === id);
    assert.equal(fact.observation, 'present');
    assert.ok(fact.refs.length, 'recoverable large questions must retain real reference handles');
  }
  assert.deepEqual(storedKinds(fixture.w, ready.task), checked);
  t.diagnostic('16-question author summary: ' + bytes(explicit.useCheck) + ' bytes');
});

let pagingFixture;

async function pagingSdk() {
  if (!pagingFixture) {
    const fixture = createTrial(join(base, 'feedback-pages'), archive());
    const kit = name => import(pathToFileURL(join(fixture.w, 'kit', name + '.mjs')).href);
    const { renderRecord } = await kit('knowledge/format');
    mkdirSync(join(fixture.k, 'kb'));
    for (const page of [
      { id: source, type: 'Evidence', name: '合成交付登记', evidence: [], source: 'synthetic', version: '1', location: '登记簿' },
      { id: control, type: 'Capability', name: '设备领用交付', evidence: [source] },
      { id: use, type: 'Scenario', name: '自助柜办理交付', evidence: [source],
        links: [{ id: 'use-delivery', rel: 'uses', to: control, kind: 'observation', scope: '值班交付', evidence: [source] }] },
      { id: 'rule.delivery-page', type: 'BusinessRule', name: '设备领用交付登记', controls: control, applies_to: [use],
        evidence: [source], claims: [{ id: 'recorded', label: '值班交付', event, stage, kind: 'observation',
          scope: '值班交付', text: '指定值班区按交付台登记凭单。', when: { '值班区': zones[0] },
          effect: { returns: '已留单' }, evidence: [source] }] },
    ]) writeFileSync(join(fixture.k, 'kb', page.id + '.md'), renderRecord(page));
    fixture.git('add', '--', 'kb');
    fixture.git('commit', '-qm', 'Synthetic reference for paging checks');
    writeFileSync(join(fixture.publicRoot, 'office.txt'), zones.slice(0, 12).map(zone =>
      JSON.stringify({ '值班区': zone, '登记处': zone + '交付台', '结果': '已留单' })).join('\n') + '\n');
    // Keep one other authorized source member so feedback continuation can be
    // tested independently of whether feedback alone makes a cursor resumable.
    writeFileSync(join(fixture.publicRoot, 'zz-directory.md'), '# 交付台目录\n核对值班区和凭单。\n');
    const { assemble } = await kit('api/workspace');
    pagingFixture = { fixture, assemble, kit };
  }
  let available = [];
  const requests = [];
  const { fixture, assemble, kit } = pagingFixture;
  const sdk = assemble(fixture.w, { version: 'budget-paging-test', useFeedback: {
    version: 'authorized-local-feedback',
    read({ refs, cursor, pageSize }) {
      requests.push({ refs, cursor });
      const rows = refs ? available.filter(row => refs.includes(row.id)) : available;
      const start = Number(cursor ?? 0);
      const end = Math.min(start + pageSize, rows.length);
      return { items: rows.slice(start, end), coverage: end < rows.length ? 'more' : 'complete',
        ...(end < rows.length ? { nextCursor: String(end) } : {}) };
    },
  } });
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: 'office', kind: 'directory', root: fixture.publicRoot }],
  });
  return { run, requests, kit, setFeedback(rows) { available = rows; } };
}

function authorBatch(run, task, body) {
  const reply = run(['try-read', task, '--check', '--request-file', '-'], body);
  assert.equal(reply.result, 'ok');
  assert.ok(reply.useCheck);
  return reply.useCheck;
}

function continueBatches(run, task, summary, label) {
  const cursors = new Set();
  while (summary.nextCursor) {
    const cursor = summary.nextCursor;
    assert(!cursors.has(cursor) && cursors.size < 8, 'calculation continuation must advance on this small fixture');
    cursors.add(cursor);
    summary = authorBatch(run, task, { at: summary.at, cursor, requestId: label + '-' + cursors.size });
  }
  return summary;
}

function reviewItems(run, task) {
  const items = [];
  const cursors = new Set();
  let cursor;
  do {
    const { review } = run(['try-read', task, '--check', '--section', '/items', '--page-size', '20',
      ...(cursor ? ['--cursor', cursor] : [])]);
    items.push(...review.records.map(row => row.value));
    cursor = review.nextCursor;
    if (cursor) {
      assert(!cursors.has(cursor), 'review paging must advance');
      cursors.add(cursor);
    }
  } while (cursor);
  return items;
}

test('versioned source references survive a batch boundary in the public author check', async () => {
  const { run } = await pagingSdk();
  const start = run(['build', '--source', 'office', '--goal-file', '-'], '复核设备领用交付登记');
  const task = start.task;
  const item = start.next.item;
  const readings = zones.slice(0, 12).map((_, i) => run(['read', task, '--item', item,
    '--source', 'office', '--path', 'office.txt', '--lines', (i + 1) + '-' + (i + 1)]));
  const latest = readings.at(-1);
  const written = run(['submit', task, '--item', item, '--file', '-'], {
    workspace: start.workspace, task, item, input: latest.input, revision: latest.revision,
    claims: [{ ...document('设备领用交付原记录', '交付台按值班区留存设备领用记录。', latest.evidence),
      evidence: readings.map(row => row.evidence) }],
  });
  assert.equal(written.revision, latest.revision + 1);
  const reply = run(['try-read', task, '--request-file', '-'],
    ask('source-references', [question('source-question', '设备领用交付原记录')]));
  const material = reply.results[0].materials.find(row => row.record.name === '设备领用交付原记录');
  const refs = material?.evidence;
  assert.equal(new Set(refs).size, 12, 'use actual distinct source references returned by this view');
  assert.ok(refs.every(ref => ref.startsWith(reply.revision + '/')));
  const at = run(['review', task, '--summary']).useCheck.at;
  const partial = authorBatch(run, task, { requestId: 'versioned-sources', at, sources: refs });
  const firstFacts = reviewItems(run, task);
  const evidenceId = ref => ref.slice(ref.indexOf('/') + 1);
  const readRefs = items => new Set(items.filter(row => row.kind === 'source' && row.position?.lines)
    .flatMap(row => row.refs).map(evidenceId));
  assert.ok(refs.some(ref => !readRefs(firstFacts).has(evidenceId(ref))), 'the first source batch must be genuinely limited');
  continueBatches(run, task, partial, 'versioned-continuation');
  const seen = readRefs(reviewItems(run, task));
  assert.deepEqual(refs.filter(ref => !seen.has(evidenceId(ref))), [],
    'the versioned references that did not fit in the first batch must be read on a continuation');
});

test('seventeen authorized use references can be accumulated using two author requests', async () => {
  const { run, setFeedback, requests } = await pagingSdk();
  const { task, next, useCheck } = run(['build', '--source', 'office', '--goal-file', '-'], '核对交付用法登记');
  const uses = Array.from({ length: 17 }, (_, i) => 'use-' + (i + 1));
  setFeedback(uses.map(id => ({ id, item: next.item, coverage: 'complete' })));
  const first = authorBatch(run, task, { requestId: 'choose-sixteen', at: useCheck.at, uses: uses.slice(0, 16) });
  const from = requests.length;
  authorBatch(run, task, { requestId: 'add-seventeenth', at: first.at, uses: uses.slice(16) });
  assert.ok(requests.slice(from).some(row => row.refs?.includes(uses.at(-1))), 'the added usage must be looked up at its authority');
});

test('an actual reading is observed equally on the first and seventeenth feedback entry', async () => {
  const { run, setFeedback, requests } = await pagingSdk();
  const observed = [];
  for (const position of [1, 17]) {
    setFeedback([]);
    const { task, next, useCheck } = run(['build', '--source', 'office', '--goal-file', '-'], prompt);
    const original = question('observed-use', prompt, { '值班区': zones[0] });
    const reply = run(['try-read', task, '--request-file', '-'], ask('ordinary', [original]));
    assert.equal(hits(reply.results[0]).length, 1, 'the fixture must really return a matching use and input');
    const fillers = Array.from({ length: 16 }, (_, i) => ({ id: 'feedback-' + (i + 1), item: next.item, coverage: 'complete' }));
    const receipt = { id: 'observed-use', item: next.item, receipt: 'known-actual-receipt',
      version: reply.revision, question: original, input: original.inputs, point: { controls: control, use, event, stage },
      location: '交付回执返回槽', coverage: 'complete', projection: { slot: 'returns', state: 'present', value: '已留单' } };
    fillers.splice(position - 1, 0, receipt);
    setFeedback(fillers);
    const from = requests.length;
    const batch = authorBatch(run, task, { at: useCheck.at, requestId: 'feedback-order', questions: [original] });
    continueBatches(run, task, batch, 'feedback-continuation');
    assert.ok(requests.slice(from).some(row => row.cursor === '16'), 'the second authorized feedback page must actually be read');
    const actual = reviewItems(run, task).filter(row => row.basis === 'actual');
    assert.deepEqual(actual.map(row => row.refs), [['known-actual-receipt']], 'retain the actual observation at position ' + position);
    observed.push(actual.map(row => ({ refs: row.refs, observation: row.observation, projection: row.after.projection })));
  }
  assert.deepEqual(observed[0], observed[1]);
});

test('adding a question before the last authorized feedback page preserves a resumable traversal', async () => {
  const { run, setFeedback, requests } = await pagingSdk();
  const { task, next, useCheck } = run(['build', '--source', 'office', '--goal-file', '-'], prompt);
  const original = question('first-feedback-question', prompt, { '值班区': zones[0] });
  const ordinary = run(['try-read', task, '--request-file', '-'], ask('original-feedback-question', [original]));
  assert.equal(hits(ordinary.results[0]).length, 1);
  const fillers = Array.from({ length: 47 }, (_, i) => ({
    id: 'registered-use-' + (i + 1), item: next.item, coverage: 'complete',
  }));
  setFeedback([...fillers, { id: 'last-registered-use', item: next.item, receipt: 'receipt-from-the-last-page',
    version: ordinary.revision, question: original, input: original.inputs, point: { controls: control, use, event, stage },
    location: '交付回执返回槽', coverage: 'complete', projection: { slot: 'returns', state: 'present', value: '已留单' } }]);
  const first = authorBatch(run, task, { at: useCheck.at, requestId: 'first-feedback-page', questions: [original] });
  const second = authorBatch(run, task, { at: first.at, requestId: 'second-feedback-page', cursor: first.nextCursor });
  assert.ok(second.nextCursor);
  const added = authorBatch(run, task, { at: second.at, requestId: 'add-question-before-last-page',
    questions: [question('another-author-question', '异常时怎样保留交付记录？')] });
  const from = requests.length;
  const completed = continueBatches(run, task, added, 'continue-new-question');
  assert.equal(completed.counts.remaining, 0);
  assert.ok(requests.slice(from).some(row => row.cursor === '32'));
  assert.ok(reviewItems(run, task).some(row => row.basis === 'actual' && row.refs.includes('receipt-from-the-last-page')));
});

test('changed pending feedback can restart without reusing its old explicit cursor', async () => {
  const { run, setFeedback, kit } = await pagingSdk();
  const { storedEvidence } = await kit('knowledge/merge');
  const start = run(['build', '--source', 'office', '--goal-file', '-'], prompt);
  const { task, next: { item } } = start;
  const check = ['try-read', task, '--check'];
  const feedback = Array.from({ length: 10 }, (_, i) => {
    const lines = (i + 1) + '-' + (i + 1);
    const result = run(['read', task, '--item', item, '--source', 'office', '--path', 'office.txt', '--lines', lines]);
    return { id: 'bound-' + (i + 1), item, question: question('origin-' + (i + 1), prompt),
      origin: { sourceRef: result.evidence, position: result.current.at,
        evidence: storedEvidence({ id: result.evidence, ...result.verified }).id, memberRef: 'rule.delivery-page/recorded',
        point: { controls: control, use, event, stage }, role: 'positive', fields: { '值班区': '值班区' }, eventAt: '2026-06-01' } };
  });
  const fillers = Array.from({ length: 16 }, (_, i) => ({
    id: 'first-page-use-' + (i + 1), item, coverage: 'complete',
  }));
  setFeedback([...fillers, ...feedback]);
  const firstPage = run(check).useCheck;
  const first = authorBatch(run, task, { at: firstPage.at, cursor: firstPage.nextCursor, requestId: 'enter-pending-page' });
  assert.ok(first.nextCursor);
  assert.ok(!reviewItems(run, task).some(row => row.after?.feedbackId === 'bound-9'));
  const changed = feedback[8];
  const refreshed = [...fillers, ...feedback.slice(0, 8), { ...changed, origin: { ...changed.origin, eventAt: '2026-07-01' } }];
  setFeedback([...refreshed, feedback[9]]);
  assert.throws(() => run([...check, '--request-file', '-'], {
    at: first.at, cursor: first.nextCursor, requestId: 'old-feedback-cursor',
  }), { result: 'stale_input' });
  setFeedback(refreshed);
  const fresh = run(check).useCheck;
  assert.notEqual(fresh.at, first.at);
  const completed = continueBatches(run, task, fresh, 'continue-current-feedback');
  assert.equal(completed.counts.remaining, 0);
  const items = reviewItems(run, task);
  assert.ok(items.some(row => row.after?.feedbackId === 'bound-9' && row.after.eventAt === '2026-07-01'));
  assert.ok(items.some(row => row.id === 'feedback-scope' && row.refs.length === 0));
  assert.ok(!JSON.stringify(items).includes('bound-10'));
  assert.deepEqual(run(check).useCheck, completed);
});

test('later-page feedback changes reopen a running or completed check with the same first page', async () => {
  const { run, setFeedback, requests } = await pagingSdk();
  const rows = Array.from({ length: 48 }, (_, i) => ({ id: 'tracked-use-' + (i + 1), coverage: 'complete' }));
  setFeedback(rows);
  const { task, useCheck: first } = run(['build', '--source', 'office', '--goal-file', '-'], prompt);
  const check = ['try-read', task, '--check'];
  assert.ok(first.nextCursor);
  const second = run(check).useCheck;
  assert.equal(second.at, first.at);
  assert.ok(second.nextCursor);
  const from = requests.length;
  rows[19] = { ...rows[19], location: '更正后的使用位置' };
  const changed = run(check).useCheck;
  assert.notEqual(changed.at, second.at);
  assert.throws(() => run([...check, '--request-file', '-'], {
    at: second.at, cursor: second.nextCursor, requestId: 'expired-page-two',
  }), { result: 'stale_input' });
  const completed = continueBatches(run, task, changed, 'refresh-later-page');
  assert.equal(completed.counts.remaining, 0);
  assert.deepEqual(run(check).useCheck, completed);
  assert.ok(requests.slice(from).some(row => row.cursor === '32'));

  setFeedback(rows.filter(row => row.id !== 'tracked-use-20'));
  const removed = run(check).useCheck;
  assert.notEqual(removed.at, completed.at);
  const terminal = continueBatches(run, task, removed, 'finish-after-withdrawal');
  assert.equal(terminal.counts.remaining, 0);
  assert.deepEqual(run(check).useCheck, terminal);
  const items = reviewItems(run, task);
  assert.ok(items.some(row => row.id === 'feedback-scope' && row.refs.length === 0));
  assert.ok(!JSON.stringify(items).includes('tracked-use-20'));
});
