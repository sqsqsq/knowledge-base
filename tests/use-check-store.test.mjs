import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-use-check-store-'));
after(() => rmSync(base, { recursive: true, force: true }));
const product = join(base, 'product');
buildWorkspace(product);
const kit = name => pathToFileURL(join(product, 'kit', name + '.mjs')).href;
const storeModule = kit('adapters/workspace/try-read-store');
const { trialStore } = await import(storeModule);
const { createTask, histories, record, savePreparation, submit } = await import(kit('adapters/workspace/tasks'));
const { advance, validate } = await import(kit('app/production/item'));
const { writeSummary } = await import(kit('app/production/write-service'));
const { migrate } = await import(kit('adapters/workspace/migration'));
const { trialAuthorScope } = await import(kit('api/try-read'));
const { canonicalDigest } = await import(kit('shared/values'));

function fixture(name, installation = false) {
  const root = join(base, name);
  mkdirSync(root);
  if (installation) cpSync(product, root, { recursive: true });
  mkdirSync(join(root, '.kb'));
  const workspace = randomUUID();
  const task = { workspace, task: 'T1', item: 'I1', goal: '核对发放记录', version: '1', guide: 'processing',
    sources: [], knowledge: { status: 'not_configured' } };
  if (installation) writeFileSync(join(root, 'kb.workspace.json'), JSON.stringify({ format: 1, workspace, sources: [] }));
  createTask(root, task);
  const binding = { workspace, task: task.task, scope: 'approved-author', subject: { kind: 'candidate' }, revision: 'candidate-1' };
  return { root, task, binding, database: join(root, '.kb/tasks.sqlite'), store: trialStore(root).useChecks };
}

function batch(key, { at = 'view-1', input = key, requestId, signature } = {}) {
  const line = { id: 'read', kind: 'readback', basis: 'author_check', observation: 'present', support: 'literal',
    summary: '已取得可读条款', refs: ['read-1'] };
  return { key, at, input, requestId, signature, questions: [], evidence: ['e1'], uses: [],
    run: { items: [line], summary: { v: 'kb.use-check/1', subject: 'candidate', at, stop: 'limited',
      coverage: 'limited', more: false, items: [line] } } };
}

function guard({ binding, store }, preceding) {
  return { state: store.capture(binding.workspace, binding.task, binding.subject.key), preceding };
}

const copyEntry = entry => JSON.parse(JSON.stringify(entry));

function inspect(f, sql) {
  const db = new DatabaseSync(f.database, { readOnly: true });
  try { return db.prepare(sql).all().map(row => ({ ...row })); }
  finally { db.close(); }
}

test('an old task has no check record and looking up progress never initializes trial state', () => {
  const f = fixture('old-read');
  const before = readFileSync(f.database);
  const schema = () => inspect(f, "SELECT name FROM sqlite_schema WHERE name IN ('trial_records', 'trial_keys')");
  assert.ok(guard(f).state);
  assert.equal(f.store.latest(f.binding), undefined);
  assert.equal(f.store.request(f.binding, 'unseen'), undefined);
  assert.deepEqual(f.store.priorQuestions(f.binding), []);
  assert.deepEqual(f.store.authorQuestions(f.binding.workspace, f.binding.task, trialAuthorScope(), f.binding.revision), []);
  assert.deepEqual(schema(), []);
  assert.deepEqual(readFileSync(f.database), before);
  assert.throws(() => f.store.latest({ ...f.binding, workspace: randomUUID() }), { result: 'out_of_scope' });
});

test('a fresh process recovers the exact committed request after a lost response', () => {
  const f = fixture('lost-response');
  const entry = batch('first', { requestId: 'request-1', signature: 'canonical-request-1' });
  const state = guard(f);
  const history = () => histories(f.root, f.task.workspace, f.task.task);
  const revision = () => writeSummary({ histories: history(), baseline: [], gaps: [] }).writeRevision;
  const before = revision();
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    import { trialStore } from ${JSON.stringify(storeModule)};
    const { root, binding, entry, guard } = JSON.parse(readFileSync(0, 'utf8'));
    trialStore(root).useChecks.append(binding, entry, guard);
    process.exit(73);
  `], { encoding: 'utf8', input: JSON.stringify({ root: f.root, binding: f.binding, entry, guard: state }) });
  assert.equal(child.status, 73, child.stderr);
  assert.equal(child.stdout, '');
  assert.deepEqual(f.store.request(f.binding, 'request-1'), { ...copyEntry(entry), revision: f.binding.revision });
  assert.deepEqual(f.store.append(f.binding, entry, state), { entry: copyEntry(entry), replay: true });
  assert.throws(() => f.store.append(f.binding, { ...entry, signature: 'another-request' }, state), { result: 'invalid_arguments' });
  assert.throws(() => f.store.append({ ...f.binding, revision: 'candidate-2' }, entry, state), { result: 'stale_input' });
  const baseline = { ...f.binding, subject: { kind: 'baseline' } };
  assert.equal(f.store.latest(baseline), undefined);
  assert.throws(() => f.store.append(baseline, entry, state), { result: 'stale_input' });
  assert.equal(revision(), before);
  assert.deepEqual(inspect(f, 'SELECT kind, count(*) AS count FROM trial_records GROUP BY kind'), [{ kind: 'check', count: 1 }]);
  assert.deepEqual(inspect(f, "SELECT name FROM sqlite_schema WHERE name='trial_keys'"), []);
  assert.equal(trialStore(f.root).reviewed(f.binding.workspace, f.binding.task, 'candidate-1'), false);
});

test('a pending batch cannot commit after a source observation, candidate submission or a different preparation', () => {
  const f = fixture('local-race');
  const entry = batch('pending');
  const beforeRead = guard(f);
  record(f.root, f.task, { id: 'e1', source: 'manual', path: 'policy.md', lines: '3-3', digest: 'proof' });
  assert.throws(() => f.store.append(f.binding, entry, beforeRead), { result: 'stale_input' });

  const beforeSubmit = guard(f);
  const history = histories(f.root, f.task.workspace, f.task.task)[0];
  const step = advance(history).next;
  const raw = JSON.stringify({ workspace: f.task.workspace, task: f.task.task, item: f.task.item,
    revision: step.revision, input: step.input, unknown: ['复核发放记录'] });
  submit(f.root, f.task, raw, validate(history, raw), []);
  assert.throws(() => f.store.append(f.binding, entry, beforeSubmit), { result: 'stale_input' });

  const prepare = key => savePreparation(f.root, histories(f.root, f.task.workspace, f.task.task),
    { key, patch: '.kb/changes/fixture.patch', target: 'K', ref: 'refs/heads/main', base: null, changes: [] });
  prepare('before');
  const old = { ...f.binding, subject: { kind: 'prepared', key: 'before' }, revision: 'prepared-view' };
  const pinned = guard({ ...f, binding: old });
  prepare('after');
  assert.throws(() => f.store.append(old, entry, pinned), { result: 'stale_input' });
  assert.throws(() => f.store.capture(old.workspace, old.task, old.subject.key), { result: 'stale_input' });
  assert.deepEqual(inspect(f, "SELECT name FROM sqlite_schema WHERE name LIKE 'trial_%'"), []);
});

test('scoped check progress cannot overwrite another worker or count as an ordinary answer', () => {
  const f = fixture('new-progress');
  const state = guard(f);
  trialStore(f.root).transaction(f.binding.workspace, f.binding.task, store => {
    store.save({ scope: f.binding.scope, revision: f.binding.revision, kind: 'question', key: 'auto:one' },
      { refs: ['private'], question: { id: 'private', question: '另一题', role: '读者', purpose: 'explain' } });
  });
  const first = batch('one');
  assert.equal(f.store.append(f.binding, first, state).replay, false);
  assert.equal(f.store.append(f.binding, first, state).replay, true);
  assert.throws(() => f.store.append(f.binding, batch('two'), state), { result: 'stale_input' });
  const second = batch('two', { at: 'view-2', requestId: 'request-2', signature: 'request-2-signature' });
  assert.equal(f.store.append(f.binding, second, guard(f, first.key)).replay, false);
  assert.deepEqual(f.store.latest(f.binding), copyEntry(second));
  assert.deepEqual(f.store.latest(f.binding, first.at), copyEntry(first));
  const narrowed = { ...f.binding, scope: 'new-scope-after-revocation' };
  assert.equal(f.store.latest(narrowed), undefined);
  assert.equal(f.store.request(narrowed, 'request-2'), undefined);
  assert.equal(trialStore(f.root).reviewed(f.binding.workspace, f.binding.task, f.binding.revision), false);
  assert.deepEqual(inspect(f, 'SELECT kind, count(*) AS count FROM trial_records GROUP BY kind ORDER BY kind'), [
    { kind: 'check', count: 2 }, { kind: 'question', count: 1 },
  ]);
});

test('single-writer migration preserves checks without reopening the retired writer', () => {
  const f = fixture('migrate-before', true);
  const destination = join(base, 'migrate-after');
  cpSync(product, destination, { recursive: true });
  const entry = batch('before-move', { requestId: 'migrated', signature: 'migrated-signature' });
  const state = guard(f);
  f.store.append(f.binding, entry, state);
  assert.equal(migrate(destination, { from: f.root, identity: f.binding.workspace, apply: true, stopped: true, rollback: false }).result,
    'migrated');
  assert.throws(() => f.store.append(f.binding, entry, state), { result: 'stale_input' });
  const next = trialStore(destination).useChecks;
  assert.deepEqual(next.latest(f.binding), copyEntry(entry));
  assert.deepEqual(next.request(f.binding, 'migrated'), { ...copyEntry(entry), revision: f.binding.revision });
  assert.deepEqual(next.append(f.binding, entry, guard({ ...f, store: next })), { entry: copyEntry(entry), replay: true });
});

test('prior questions reuse the latest readable candidate or baseline without taking prepared and private questions', () => {
  const f = fixture('prior-questions');
  const question = (id, inputs, text = '发放前核对什么？') => ({ id, question: text, role: '核对者', purpose: 'explain', inputs });
  const native = question('open', { qualified: false });
  const wire = question('open', { qualified: 'false' });
  const neighbor = question('adjacent', { qualified: true });
  const baseline = { ...f.binding, subject: { kind: 'baseline' }, revision: 'baseline-1' };
  const baseQuestion = question('baseline', { channel: 'manual' });
  const append = (binding, key, questions, preceding) => f.store.append(binding, { ...batch(key), questions },
    guard({ ...f, binding }, preceding));
  append(baseline, 'initial', [baseQuestion]);
  assert.deepEqual(f.store.priorQuestions(f.binding), [baseQuestion]);
  append(f.binding, 'first', [native, neighbor]);
  append(f.binding, 'second', [wire, native], 'first');
  const preparedKey = 'different-plan';
  savePreparation(f.root, histories(f.root, f.task.workspace, f.task.task),
    { key: preparedKey, patch: '.kb/changes/example.patch', target: 'K', ref: 'refs/heads/main', base: null, changes: [] });
  append({ ...f.binding, subject: { kind: 'prepared', key: preparedKey } }, 'prepared', [question('private-plan', {})]);
  trialStore(f.root).transaction(f.binding.workspace, f.binding.task, records => records.save({
    scope: f.binding.scope, revision: f.binding.revision, kind: 'question', key: 'private-question',
  }, { question: question('isolated-reader', {}), refs: ['private-proof'] }));
  const before = readFileSync(f.database);
  const revised = { ...f.binding, revision: 'candidate-2' };
  assert.deepEqual(f.store.priorQuestions(revised), [wire, native, neighbor]);
  assert.deepEqual(f.store.priorQuestions({ ...revised, scope: 'changed-author-scope' }), []);
  assert.deepEqual(readFileSync(f.database), before);
});

test('a full author can reuse questions after adding a work item while old results retain their complete scope', () => {
  const f = fixture('full-author-questions');
  const { workspace, task, revision } = f.binding;
  const initial = { ...f.binding, scope: 'full-A', questionScope: 'same-author-and-sources' };
  const expanded = { ...initial, scope: 'full-A-and-B' };
  const partial = { ...initial, scope: 'partial-B', questionScope: undefined };
  const other = { ...initial, scope: 'other-author', questionScope: 'different-author' };
  const question = (id, qualified) => ({ id, question: '交付前检查什么？', role: '核对者', purpose: 'explain', inputs: { qualified } });
  const native = question('native', false);
  const legacy = question('old-untagged', 'false');
  const old = { ...initial, questionScope: undefined };
  const append = (binding, entry, preceding) => f.store.append(binding, entry, guard({ ...f, binding }, preceding));
  append(old, { ...batch('legacy'), questions: [legacy] });
  const saved = { ...batch('first-full', { requestId: 'diagnostic', signature: 'typed-input' }), questions: [native] };
  append(initial, saved, 'legacy');
  append(partial, { ...batch('partial'), questions: [question('partial', false)] });
  append(other, { ...batch('other'), questions: [question('other', true)] });
  trialStore(f.root).transaction(workspace, task, records => records.save({
    scope: initial.questionScope, revision, kind: 'question', key: 'isolated-reader',
  }, { question: question('isolated-reader', true), refs: ['separate'] }));
  const before = readFileSync(f.database);
  assert.deepEqual(f.store.priorQuestions(expanded), [native]);
  assert.deepEqual(f.store.priorQuestions({ ...expanded, revision: 'after-writing-B' }), [native]);
  assert.deepEqual(f.store.priorQuestions(initial), [native, legacy]);
  assert.deepEqual(f.store.priorQuestions(old), [legacy]);
  assert.deepEqual(f.store.priorQuestions(partial), [question('partial', false)]);
  assert.deepEqual(f.store.priorQuestions({ ...initial, questionScope: 'renewed-source-access' }), [legacy]);
  assert.deepEqual(f.store.priorQuestions({ ...expanded, questionScope: 'renewed-source-access' }), []);
  assert.equal(f.store.latest(expanded), undefined);
  assert.equal(f.store.request(expanded, saved.requestId), undefined);
  assert.deepEqual(f.store.request(initial, saved.requestId), { ...copyEntry(saved), revision });
  assert.deepEqual(readFileSync(f.database), before);
});

test('ordinary author questions retain typed inputs only within the approved task, scope and trial revision', () => {
  const f = fixture('ordinary-author-questions');
  const { workspace, task, revision } = f.binding;
  const author = { actor: 'reviewer', scope: 'full-task' };
  const scope = trialAuthorScope(author);
  const separate = canonicalDigest(['host_bound', 'reader-session', author.actor, author.scope]);
  const question = (id, inputs) => ({ id, question: '什么情形可送达？', role: '作者', purpose: 'explain', ...(inputs && { inputs }) });
  const native = question('native', { qualified: false });
  const wire = question('wire', { qualified: 'false' });
  const natural = question('natural');
  const recordsFor = (taskId, action) => trialStore(f.root).transaction(workspace, taskId, action);
  const saveQuestion = (records, value, pin = {}) => records.save({ scope, revision, kind: 'question', key: value.id, ...pin },
    { question: value, refs: ['returned-proof'] });
  recordsFor(task, records => {
    for (const value of [natural, native, wire]) saveQuestion(records, value);
    saveQuestion(records, question('other-revision'), { revision: 'candidate-unused' });
    saveQuestion(records, question('private-reader'), { scope: separate });
    saveQuestion(records, question('local-author'), { scope: trialAuthorScope() });
    records.save({ scope, revision, kind: 'answer', key: native.id }, { answer: '首答正文', refs: ['answer-proof'] });
  });
  createTask(f.root, { ...f.task, task: 'T2', item: 'I2' });
  recordsFor('T2', records => saveQuestion(records, question('other-task')));
  const before = readFileSync(f.database);
  assert.deepEqual(f.store.authorQuestions(workspace, task, scope, revision), [wire, native, natural]);
  assert.deepEqual(f.store.authorQuestions(workspace, task, trialAuthorScope({ ...author, scope: 'now-limited' }), revision), []);
  assert.deepEqual(f.store.authorQuestions(workspace, task, scope, 'new-revision'), []);
  assert.throws(() => f.store.authorQuestions(randomUUID(), task, scope, revision), { result: 'out_of_scope' });
  assert.deepEqual(readFileSync(f.database), before);
});
