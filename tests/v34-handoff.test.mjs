import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { author, integrationVersion, json, launch, load, manage, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';

const material = {
  common: '校验凭证随工单登记。',
  left: '复核差值按量具精度归零后，跳过第二次登记。',
  right: '超出限值时拒绝发放，并保留未完成标志。',
  weakened: '复核差值为零时跳过第二次登记。',
};

function checkItems(run, task, selection) {
  const findings = [];
  let cursor;
  do {
    const page = run(['try-read', task, '--check', '--section', '/items', ...(cursor ? ['--cursor', cursor] : []),
      ...(selection ? ['--request-file', '-'] : [])], selection);
    findings.push(...page.review.records.map(row => row.value));
    cursor = page.review.nextCursor;
  } while (cursor);
  return findings;
}

test('v3.4 compares authorized drafts, follows a partial write, and reads the adopted version independently', async t => {
  const products = unpackProducts(t);
  const guide = join(products.base, 'measurement.md');
  const service = join(products.base, 'release.mjs');
  writeFileSync(guide, ['# 校验凭证', material.common, material.left, ''].join('\n'));
  writeFileSync(service, [
    'export function release(overLimit, order) {',
    '  if (overLimit) { order.complete = false; return "rejected"; }',
    '  return "ready";',
    '}',
    '',
  ].join('\n'));

  function draft(label, text, path, lines) {
    const sandbox = products.sandbox(label);
    const { run } = sandbox;
    sandbox.init([sandbox.source('measurement', { 'measurement.md': guide, 'release.mjs': service })]);
    const built = run(['build', '--source', 'measurement', '--goal-file', '-'], '校验凭证和复核差值怎样登记？');
    const task = built.task;
    const item = built.next.item;
    const basis = (file, span) => run(['read', task, '--item', item, '--source', 'measurement', '--path', file, '--lines', span]).evidence;
    const common = basis('measurement.md', '2-2');
    const original = basis(path, lines);
    const api = author(run, task);
    const written = api.write(api.form('original-draft', [
      ['voucher', 'object', { item, name: '校验凭证', type: 'Capability', anchor: '校验凭证', basis: common }],
      ['common', 'claim', { item, target: '@voucher', kind: 'observation', scope: '凭证登记', text: material.common, basis: common }],
      ['detail', 'claim', { item, target: '@voucher', kind: 'observation', scope: '凭证登记', text, basis: original }],
    ]));
    assert.equal(written.result, 'saved', JSON.stringify(written.items));
    const exportPage = (options = [], code = 0) => run(['review', task, '--section', '/handoff', ...options], undefined, code);
    return { ...sandbox, ...api, task, item, original, exportPage,
      target: written.items.find(row => row.id === 'voucher').ref,
      detail: written.items.find(row => row.id === 'detail').ref };
  }

  const left = draft('procedure', material.left, 'measurement.md', '3-3');
  const right = draft('implementation', material.right, 'release.mjs', '2-2');
  assert.equal(json(join(left.w, 'kit', 'version.json')).handoffCompareV, 1);
  assert.equal(json(join(products.access, 'release.json')).handoffCompareV, undefined);
  const { capabilities, negotiate, workspaceResponse } = await load(left.w, 'api/workspace');
  assert.equal(capabilities.handoffCompareV, 1);
  assert.equal(negotiate({ handoffCompareV: 9 }).status, 'unsupported');
  const options = side => ['review', side.task, '--compare-file', '-'];
  const leftPage = left.exportPage();
  const rightPage = right.exportPage();
  const peer = (page, text) => page.review.records.find(record => record.value.text === text)?.value.ref;
  for (const [source, target, text] of [[leftPage, right, material.left], [rightPage, left, material.right]]) {
    assert.ok(peer(source, text));
    const { peerComparison } = target.run(options(target), source);
    assert.equal(peerComparison.peerComplete, true);
    assert.equal(peerComparison.currentComplete, true);
    assert.equal(peerComparison.records.find(row => row.ref === peer(source, text))?.state, 'peer_only');
    assert.ok(peerComparison.records.find(row => row.ref === peer(source, material.common))?.candidates.length);
  }

  const paged = left.exportPage(['--page-size', '1']);
  assert.equal(paged.review.more, true);
  const last = left.exportPage(['--page-size', '1', '--cursor', paged.review.nextCursor]);
  assert.equal(last.review.more, false);
  for (const page of [paged, last]) assert.equal(right.run(options(right), page).peerComparison.peerComplete, false);
  assert.equal(right.run(['review', right.task, '--compare-file', guide], undefined, 2).result, 'invalid_arguments');
  await assert.rejects(() => manage(right).then(secured => secured.run(options(right), JSON.stringify(leftPage))), { result: 'out_of_scope' });

  const prompt = { id: 'voucher', question: '校验凭证和复核差值怎样登记？', purpose: 'explain', role: '复核人' };
  const first = left.trial({ op: 'ask', requestId: 'first-reader', questions: [prompt] });
  const ref = first.results[0].materials[0].member.ref;
  const answer = { op: 'answer', requestId: 'original-answer', questionId: 'voucher', revision: first.revision, answer: material.left,
    refs: [ref], unresolved: [] };
  const firstAnswer = left.trial(answer);
  left.run(options(left), rightPage);
  assert.deepEqual(left.trial(answer), firstAnswer);
  assert.equal(left.review().trial.answered, true);

  const partialRequest = { mode: 'apply', request: 'partial', at: left.review().writeRevision,
    intents: [
      { id: 'shorten', op: 'replace', group: 'save', item: left.item, target: left.detail, text: material.weakened, basis: [left.original] },
      { id: 'unresolved', op: 'claim', group: 'refuse', item: left.item, target: 'unregistered', kind: 'observation',
        text: '另一份量具说明尚待核。', basis: [left.original] },
    ] };
  const partial = left.run(['write', left.task, '--request-file', '-'], partialRequest);
  assert.equal(partial.result, 'partial', JSON.stringify(partial.items));
  assert.equal(partial.items.find(row => row.id === 'shorten').status, 'saved');
  const details = checkItems(left.run, left.task);
  const rejected = details.find(row => row.before?.intent === 'unresolved');
  assert.equal(rejected?.before.stage, 'intent', JSON.stringify(details));
  assert.equal(rejected.after.stage, 'saved');
  assert.equal(rejected.observation, 'missing');
  const changed = details.find(row => row.before?.stage === 'previous_candidate' && row.before.text === material.left);
  assert.equal(changed?.after.text, material.weakened, JSON.stringify(details));
  assert.equal(changed.support, 'literal');
  assert.equal(changed.outcome, 'unknown');
  assert.ok(!details.some(row => row.before?.text === material.common));
  const db = new DatabaseSync(join(left.w, '.kb', 'tasks.sqlite'));
  try {
    const removed = db.prepare("DELETE FROM trial_records WHERE task=? AND kind='check' AND json_extract(data, '$.entry.at')=?")
      .run(left.task, partial.useCheck.at);
    assert.equal(removed.changes, 1);
  } finally {
    db.close();
  }
  const recovered = left.run(['write', left.task, '--request-file', '-'], partialRequest);
  assert.equal(recovered.replay, true);
  assert.equal(recovered.result, 'partial');
  const replay = checkItems(left.run, left.task);
  assert.ok(replay.some(row => row.id === rejected.id && row.observation === 'missing'));
  assert.ok(replay.some(row => row.id === changed.id && row.observation === 'different'));
  assert.equal(left.exportPage(['--page-size', '1', '--cursor', paged.review.nextCursor], 4).result, 'stale_input');
  assert.equal(left.run(options(left), { ...rightPage, targetRevision: leftPage.review.revision }, 4).result, 'stale_input');

  const updated = left.exportPage();
  assert.ok(peer(updated, material.weakened));
  assert.equal(peer(updated, material.left), undefined);
  const prepared = left.run(['prepare', left.task]);
  assert.equal(prepared.result, 'prepared', JSON.stringify(prepared));
  assert.equal(prepared.useCheck.subject, 'prepared');
  assert.ok(!checkItems(left.run, left.task, { at: prepared.useCheck.at, subject: { kind: 'prepared', key: prepared.key } })
    .some(row => row.after?.stage === 'prepared' && row.observation === 'missing'));
  assert.equal(left.run(['status', left.task]).adoption.result, 'not_seen');
  const adopted = await mergePatch(left, left.task, prepared);
  const adoption = left.run(['status', left.task]).adoption;
  assert.equal(adoption.result, 'visible');
  assert.equal(adoption.commit, adopted);
  assert.deepEqual(workspaceResponse({ result: 'ok', workspace: 'workspace', task: left.task, adoption,
    gaps: ['内容'.repeat(800_000)] }, { command: 'status' }).adoption, adoption);
  const large = { ...adoption, records: Array.from({ length: 2000 }, (_, index) => ({ id: 'record'.repeat(100) + index,
    status: 'visible' })) };
  const limited = workspaceResponse({ result: 'ok', workspace: 'workspace', task: left.task, adoption: large,
    gaps: ['内容'.repeat(800_000)] }, { command: 'status' });
  assert.deepEqual(limited.adoption, { result: 'visible', commit: adopted, base: adoption.base, recordCount: large.records.length, limited: true });

  writeFileSync(join(products.access, 'kb.targets.json'), JSON.stringify({ format: 1, targets: [{ id: left.label, root: left.k,
    ref: 'refs/heads/main' }] }));
  const published = launch(products.base, join(products.access, 'kb-access.cmd'), [], JSON.stringify({
    v: 1, op: 'context', requestId: 'recipient', target: left.label, question: prompt.question, snapshot: adopted,
  }));
  assert.equal(published.code, 0, JSON.stringify(published));
  assert.equal(published.body.snapshot, adopted);
  assert.ok(published.body.items.some(row => row.content?.includes(material.weakened) && row.content.includes(material.common)));
  assert.ok(!JSON.stringify(published.body).includes(material.right));

  await t.test('withdrawing the sole readable candidate returns to baseline and records the change', () => {
    const local = products.sandbox('withdrawal');
    const { run } = local;
    local.init([local.source('measurement', { 'measurement.md': guide })]);
    const built = run(['build', '--source', 'measurement', '--goal-file', '-'], '复核差值怎样登记？');
    const { task } = built;
    const { item } = built.next;
    const original = run(['read', task, '--item', item, '--source', 'measurement', '--path', 'measurement.md', '--lines', '3-3']);
    const submission = run(['submit', task, '--item', item, '--file', '-'], {
      workspace: built.workspace, task, item, revision: original.revision, input: original.input,
      claims: [{ subject: '复核差值登记', kind: 'document', scope: '凭证登记', text: material.left, evidence: [original.evidence] }],
    });
    assert.equal(submission.useCheck.subject, 'candidate');
    const { writeRevision, writeReferences } = run(['review', task]);
    const target = writeReferences.find(row => row.kind === 'claim' && row.name === material.left)?.ref;
    assert.ok(target);
    const withdrawn = run(['write', task, '--request-file', '-'], {
      request: 'withdraw-sole-claim', at: writeRevision, mode: 'apply', intents: [
        { id: 'withdraw', op: 'withdraw', item, target, reason: '这次范围先留待核对', basis: [original.evidence] },
      ],
    });
    assert.equal(withdrawn.result, 'saved', JSON.stringify(withdrawn));
    assert.equal(withdrawn.useCheck.subject, 'baseline');
    const stage = checkItems(run, task).find(row => row.before?.stage === 'previous_candidate');
    assert.equal(stage?.before.text, material.left, JSON.stringify(withdrawn.useCheck));
    assert.equal(stage.after.stage, 'readable');
    assert.equal(run(['review', task, '--section', '/handoff']).review.records.length, 0);
  });

  await t.test('an unreadable former rule leaves an explicit comparison limit after the next submission', () => {
    const local = products.sandbox('limited-previous');
    const { run } = local;
    local.init([local.source('measurement', { 'measurement.md': guide })]);
    const built = run(['build', '--source', 'measurement', '--goal-file', '-'], '复核差值怎样登记？');
    const { task } = built;
    const { item } = built.next;
    const original = run(['read', task, '--item', item, '--source', 'measurement', '--path', 'measurement.md']);
    const evidence = [original.evidence];
    const scope = '凭证登记';
    const draft = { kind: 'implementation', scope, evidence };
    const object = (subject, type) => ({ ...draft, form: 'object', subject, text: subject,
      detail: { name: subject, type, identity: { namespace: 'measurement', key: subject, period: 'initial' } } });
    const active = { id: 'active', event: 'check', exit: 'standard', state: ['open'], when: { route: 'standard' },
      effect: { state: 'unchanged', returns: 'skipped', sends: [] }, text: material.left, evidence };
    const waiting = { id: 'awaiting', event: 'check', exit: 'manual', when: { route: 'manual' },
      effect: { state: 'unchanged', returns: 'deferred', sends: [] }, text: '手工复核仍待登记。', evidence };
    const rule = branches => ({ ...draft, form: 'rule', subject: '复核差值', text: '复核差值登记',
      detail: { controls: '计量凭证', applies_to: '复核', branches } });
    const observed = { by: 'read', evidence };
    const inventory = [
      { ...observed, id: 'action', kind: 'event', on: '计量凭证', name: 'check', conditions: { route: { named: ['standard', 'manual'] } } },
      { ...observed, id: 'states', kind: 'state', owner: '计量凭证', values: ['open', 'waiting'] },
      { ...observed, id: 'standard', kind: 'exit', entry: 'check', returns: 'skipped', line: 3, did: [] },
      { ...observed, id: 'manual', kind: 'exit', entry: 'check', returns: 'deferred', line: 3, did: [] },
    ];
    const submission = { workspace: built.workspace, task, item, revision: original.revision, input: original.input, inventory };
    const submit = (step, claims) => run(['submit', task, '--item', item, '--file', '-'], { ...submission, ...step, claims });
    const registered = [object('计量凭证', 'Capability'), object('复核', 'Scenario'),
      { ...draft, form: 'claim', subject: '计量凭证', text: material.common }];
    const first = submit({}, [...registered, rule([active, waiting])]);
    assert.equal(first.revision, 1, JSON.stringify(first));
    const earlier = run(['review', task, '--section', '/handoff']);
    assert.equal(earlier.review.coverage, 'limited');
    assert.ok(!earlier.review.records.some(row => row.value.text === material.left));
    const second = submit({ revision: first.revision, input: first.next.input }, [...registered,
      rule([{ ...active, text: material.weakened }, { ...waiting, state: ['waiting'] }])]);
    assert.equal(second.revision, 2, JSON.stringify(second));
    const latest = run(['review', task, '--section', '/handoff']);
    assert.ok(latest.review.records.some(row => row.value.text === material.weakened), JSON.stringify(latest));
    const limit = checkItems(run, task).find(row => row.before?.stage === 'previous_candidate' && row.before.complete === false);
    assert.equal(limit?.observation, 'incomplete');
    assert.equal(limit.support, 'unknown');
  });

  await t.test('preparation reports a visible candidate field excluded from the actual combination', async () => {
    const delivery = products.sandbox('held');
    const file = join(products.base, 'receipt.mjs');
    writeFileSync(file, ['function registerReceipt() { return "receipt"; }',
      'export function dispatchParcel() { return registerReceipt(); }', ''].join('\n'));
    delivery.init([delivery.source('parcel', { 'receipt.mjs': file })]);
    const { assemble } = await load(delivery.w, 'api/workspace');
    const { identifier } = await load(delivery.w, 'knowledge/identity');
    const identity = key => ({ namespace: 'parcel-fixture', key, period: 'initial' });
    const parcel = identifier(identity('dispatchParcel'), []);
    const register = identifier(identity('registerReceipt'), []);
    const run = assemble(delivery.w, { version: integrationVersion, sourceCoverage: {
      sourceCoverageV: 1,
      authorize: () => true,
      interpret(frame) {
        return frame.anchors.flatMap(anchor => anchor.rows.filter(row => row.kind === 'use' && row.target === 'registerReceipt')
          .flatMap(row => frame.read(row.evidence[0])?.includes('registerReceipt()') ? [{ anchor: anchor.id,
            reason: 'source invocation', evidence: [row.evidence[0]],
            meaning: { kind: 'relation', relation: 'uses', from: parcel, to: register } }] : []));
      },
    } });
    const built = run(['build', '--source', 'parcel', '--goal-file', '-'], '发放寄存物时怎样登记回执？');
    const { task } = built;
    const { item } = built.next;
    const read = run(['read', task, '--item', item, '--source', 'parcel', '--path', 'receipt.mjs']);
    const assessed = run(['review', task, '--section', '/sourceCoverage/items']);
    const invocation = assessed.review.records.map(row => row.value).find(row => row.assertion.reason === 'source invocation');
    assert.ok(invocation?.assertion.evidence.length, JSON.stringify(assessed));
    const scope = '发放寄存物';
    const claim = { kind: 'implementation', scope, evidence: [read.evidence] };
    const object = (subject, type) => ({ ...claim, form: 'object', subject, text: subject,
      detail: { type, name: subject, identity: identity(subject) } });
    const submission = { workspace: built.workspace, task, item,
      input: read.input, revision: read.revision, claims: [
        object('dispatchParcel', 'Scenario'), object('registerReceipt', 'Capability'),
        { ...claim, form: 'field', subject: 'dispatchParcel', text: '发放时保留回执编号。',
          detail: { name: '回执编号', value: 'receipt', scope: '手工发放' } },
        { ...claim, evidence: invocation.assertion.evidence, form: 'link', subject: 'dispatchParcel', text: '发放调用登记',
          detail: { rel: 'uses', to: 'registerReceipt', scope: '只在试办时' } },
        { ...claim, form: 'claim', subject: 'registerReceipt', text: '登记回执使用编号。' },
      ] };
    const save = body => run(['submit', task, '--item', item, '--file', '-'], JSON.stringify(body));
    const saved = save(submission);
    assert.equal(saved.result, 'accepted', JSON.stringify(saved));
    const candidate = run(['review', task, '--section', '/handoff']);
    assert.equal(candidate.review.records.find(row => row.value.fields.name === '回执编号')?.value.fields.qualifier, '手工发放');
    const staged = run(['prepare', task]);
    assert.equal(staged.result, 'prepared', JSON.stringify(staged));
    assert.ok(staged.preparation.held.includes(parcel), JSON.stringify({ preparation: staged.preparation, coverage: staged.coverage }));
    assert.ok(staged.preparation.eligible.includes(register));
    const observations = checkItems((args, input) => run(args, input ? JSON.stringify(input) : ''), task,
      { at: staged.useCheck.at, subject: { kind: 'prepared', key: staged.key } });
    const omission = observations.find(row => row.before?.fields?.name === '回执编号');
    assert.equal(omission?.before.stage, 'readable', JSON.stringify(observations));
    assert.equal(omission.after.stage, 'prepared');
    assert.equal(omission.after.held, true);
    assert.equal(omission.observation, 'missing');
    assert.equal(staged.changes.added.some(row => row.id === parcel), false);
    const revised = save({ ...submission, input: saved.next.input, revision: saved.revision,
      claims: [...submission.claims, { ...claim, form: 'claim', subject: 'registerReceipt', text: '寄存人可以核对回执编号。' }] });
    assert.equal(revised.result, 'accepted');
    assert.throws(() => run(['try-read', task, '--check', '--section', '/items', '--request-file', '-'], JSON.stringify({
      at: staged.useCheck.at, subject: { kind: 'prepared', key: staged.key },
    })), { result: 'stale_input' });
  });
});
