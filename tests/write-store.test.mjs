import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-write-store-'));
after(() => rmSync(base, { recursive: true, force: true }));
const build = join(base, 'build');
buildWorkspace(build);
const modulePath = relative => pathToFileURL(join(build, relative)).href;
const { advance, validate } = await import(modulePath('kit/app/production/item.mjs'));
const { commitWrite, createTask, histories, readWrite, record, savePreparation, submit } =
  await import(modulePath('kit/adapters/workspace/tasks.mjs'));
const { selectPreparation } = await import(modulePath('kit/app/production/coverage-delivery.mjs'));
const { parseInput, parseSaved } = await import(modulePath('kit/app/configuration.mjs'));
const { inspect } = await import(modulePath('kit/adapters/workspace/inspection.mjs'));
const { migrate } = await import(modulePath('kit/adapters/workspace/migration.mjs'));
const { recoverWrite, writeSummary, writeTask } = await import(modulePath('kit/app/production/write-service.mjs'));
const { Problem } = await import(modulePath('kit/shared/values.mjs'));
const { bindLauncher } = await import(modulePath('kit/api/workspace.mjs'));
const { assembleManagedWorkspace } = await import(modulePath('kit/api/managed-workspace.mjs'));
const { conventionCheckKey } = await import(modulePath('kit/app/production/convention-use.mjs'));

function setup(name, items = ['A', 'B', 'C', 'D']) {
  const root = join(base, name);
  mkdirSync(join(root, '.kb'), { recursive: true });
  const task = {
    workspace: 'warehouse', task: 'T1', item: 'A', goal: '器材领用', version: '1', guide: 'v1', sources: [],
    knowledge: { status: 'empty' }, scan: { facts: [], ranges: [], inventory: [], locations: [],
      items: items.map(item => ({ item, question: '核对范围', rows: [], evidence: [] })) },
  };
  return { task, root, database: join(root, '.kb/tasks.sqlite') };
}

const read = ({ root, task }, item) => histories(root, task.workspace, task.task, item)[0];

function guard(history) {
  const { item, input, revision } = advance(history).next;
  return { item, input, revision };
}

function proposal(history, line) {
  const { workspace, task } = history.task;
  const step = guard(history);
  const raw = JSON.stringify({ workspace, task, ...step, unknown: [line] });
  return { item: step.item, raw, proposal: validate(history, raw), dependencies: history.observations };
}

function group(name, rows, hasDependency = []) {
  return { id: name, guards: [...rows, ...hasDependency].map(guard),
    submissions: rows.map(row => proposal(row, `${name}-${row.task.item}`)),
    items: rows.map(row => ({ id: row.task.item, group: name, item: row.task.item, status: 'saved' })),
  };
}

const batch = ({ task }, request, groups, input = request) => ({ workspace: task.workspace, task: task.task,
  request, at: 'snapshot', input, groups });

function inspectDb(setup, read) {
  const db = new DatabaseSync(setup.database);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

test('a stale member and a read-only dependency hold their groups without leaving competing submissions', () => {
  const fixture = setup('stale');
  createTask(fixture.root, fixture.task);
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(item => read(fixture, item));
  const pending = batch(fixture, 'write-1', [group('A-B', [a, b]), group('dependent', [c], [b]), group('D', [d])]);
  const legacy = proposal(b, '另一个作者修订 B');
  submit(fixture.root, b.task, legacy.raw, legacy.proposal, []);
  const { receipt } = commitWrite(fixture.root, pending);
  assert.deepEqual(receipt.groups.map(row => row.items.map(item => item.status)),
    [['blocked', 'stale_input'], ['stale_input'], ['saved']]);
  assert.equal(receipt.groups[0].stale[0].expected.revision, 0);
  assert.equal(receipt.groups[0].stale[0].current.revision, 1);
  assert.deepEqual(inspectDb(fixture, db => db.prepare('SELECT item,revision FROM submissions ORDER BY item').all()
    .map(row => [row.item, row.revision])), [['B', 1], ['D', 1]]);
  assert.deepEqual(advance(read(fixture, 'D')).candidate.unknown, ['D-D']);
  assert.deepEqual(readWrite(fixture.root, 'warehouse', 'T1', 'write-1'), JSON.parse(JSON.stringify(receipt)));
  assert.throws(() => readWrite(fixture.root, 'other', 'T1', 'write-1'), { result: 'out_of_scope' });
  assert.throws(() => commitWrite(fixture.root, { ...pending, input: 'different request' }), { result: 'invalid_arguments' });
});

test('new source observation changes the write and preparation preconditions without raising the revision', () => {
  const fixture = setup('observation');
  createTask(fixture.root, fixture.task);
  const a = read(fixture, 'A');
  const b = read(fixture, 'B');
  record(fixture.root, b.task, { id: 'e1', source: 'handbook', path: 'issue.md', digest: 'a1', version: 'v1', lines: '3-3' });
  const { receipt } = commitWrite(fixture.root, batch(fixture, 'write-2', [group('A-B', [a, b])]));
  const [changed] = receipt.groups[0].stale;
  assert.equal(changed.current.revision, changed.expected.revision);
  assert.notEqual(changed.current.input, changed.expected.input);
  assert.deepEqual(read(fixture, 'A').submissions, []);
  const prepared = { key: 'preparation-1', patch: '.kb/changes/1.patch', target: 'records', ref: 'refs/heads/main', base: null, changes: [] };
  assert.throws(() => savePreparation(fixture.root, [a, b], prepared), { result: 'stale_input' });
  savePreparation(fixture.root, [a, read(fixture, 'B')], prepared);
  assert.deepEqual(read(fixture, 'A').prepared, prepared);
});

function writeHarness(fixture, items, extra = {}) {
  const { root } = fixture;
  const load = () => ({ histories: items.map(item => read(fixture, item)), baseline: [], gaps: [], ...extra });
  return { load, store: {
    read: (workspace, task, request) => readWrite(root, workspace, task, request),
    commit: batch => commitWrite(root, batch),
  } };
}

test('same-item groups compile, preview and save through real candidate revisions and current authorization', () => {
  const fixture = setup('authoring', ['A']);
  createTask(fixture.root, fixture.task);
  const original = '现行条款 1　器材交付由领用人确认。';
  record(fixture.root, fixture.task, { id: 'e1', source: 'handbook', path: 'issue.md', digest: 'digest-1',
    version: 'v1', lines: '1-1' });
  const { load, store } = writeHarness(fixture, ['A'], {
    identity: { strategy: 'anchored-local/1', namespace: 'laboratory', period: 'initial' },
    evidenceText: (_history, ref) => ref.id === 'e1' ? original : undefined,
  });
  const summary = writeSummary(load());
  const basis = summary.writeReferences.find(ref => ref.kind === 'evidence').ref;
  const intents = [
    { id: 'object', op: 'object', name: '器材交付', type: 'Capability', basis: [basis] },
    { id: 'note1', op: 'note', text: '编号待核' },
    { id: 'note2', op: 'note', text: '异常交接待复查' },
  ];
  const input = { request: 'write-intents', at: summary.writeRevision, mode: 'apply', intents };
  const preview = writeTask(store, load, { ...input, mode: 'preview' });
  assert.deepEqual(preview.items.map(item => item.status), ['preview', 'preview', 'preview']);
  assert.equal(read(fixture, 'A').submissions.length, 0);
  assert.equal(readWrite(fixture.root, 'warehouse', 'T1', input.request), undefined);
  const result = writeTask(store, load, input);
  assert.equal(result.result, 'saved');
  assert.deepEqual(result.items.map(item => item.status), ['saved', 'saved', 'saved']);
  assert.deepEqual(result.delta.map(change => change.after.name).filter(name => name === '器材交付'), ['器材交付']);
  assert.deepEqual(advance(read(fixture, 'A')).candidate.unknown, ['编号待核', '异常交接待复查']);
  assert.deepEqual(result.groups.flatMap(group => group.steps.map(step => step.revision)), [1, 2, 3]);
  assert.notEqual(result.revision, input.at);
  assert.deepEqual(writeTask(store, load, JSON.stringify(input)), { ...result, replay: true });
  assert.equal(recoverWrite(store, load, input.request).original.request, input.request);
  const lateBasis = () => ({ ...load(), gaps: ['来源已更新，请复查原证据'] });
  assert.equal(recoverWrite(store, lateBasis, input.request).continuable, false);
  const unauthorized = () => { throw new Problem('out_of_scope', '撤回编写权限'); };
  assert.throws(() => writeTask(store, unauthorized, input), { result: 'out_of_scope' });
  assert.throws(() => recoverWrite(store, () => ({ ...load(), authority: 'another-grant' }), input.request), { result: 'out_of_scope' });
});

test('a new observation during a real authoring request leaves the entire dependent group out', () => {
  const fixture = setup('authoring-race', ['A', 'B', 'C']);
  createTask(fixture.root, fixture.task);
  const { load, store } = writeHarness(fixture, ['A', 'B', 'C']);
  const input = { request: 'race', at: writeSummary(load()).writeRevision, mode: 'apply', intents: [
    { id: 'note-a', op: 'note', group: 'pair', item: 'A', text: '甲处待查' },
    { id: 'note-b', op: 'note', group: 'pair', item: 'B', text: '乙处待查' },
    { id: 'note-c', op: 'note', item: 'C', text: '独立范围待查' },
  ] };
  const result = writeTask({ ...store, commit(batch) {
    record(fixture.root, read(fixture, 'B').task, { id: 'late', source: 'handbook', path: 'late.md',
      digest: 'late-digest', version: 'v1', lines: '2-2' });
    return store.commit(batch);
  } }, load, input);
  assert.equal(result.result, 'partial');
  assert.deepEqual(result.items.map(item => item.status), ['blocked', 'stale_input', 'saved']);
  assert.deepEqual(['A', 'B', 'C'].map(item => read(fixture, item).submissions.length), [0, 0, 1]);
  assert.equal(result.continuable, false);
  assert.deepEqual(writeTask(store, load, input), { ...result, replay: true });
});

test('an observation in another work item is still the actual basis in composed readback', () => {
  const fixture = setup('cross-item', ['A', 'B']);
  createTask(fixture.root, fixture.task);
  const basis = { id: 'other-basis', source: 'handbook', path: 'issue.md', digest: 'digest-cross',
    version: 'v1', lines: '1-1' };
  record(fixture.root, fixture.task, basis);
  const { load, store } = writeHarness(fixture, ['A', 'B'], {
    identity: { strategy: 'anchored-local/1', namespace: 'laboratory', period: 'initial' },
    evidenceText: (_history, ref) => ref.id === basis.id ? '现行条款 1　领取器材需完成交接。' : undefined,
  });
  const first = writeTask(store, load, { request: 'object', at: writeSummary(load()).writeRevision, mode: 'apply',
    intents: [{ id: 'object', op: 'object', name: '器材交接', type: 'Capability', item: 'A', basis: [basis.id] }] });
  assert.equal(first.items[0].status, 'saved');
  const next = writeTask(store, load, { request: 'statement', at: first.revision, mode: 'apply',
    intents: [{ id: 'claim', op: 'claim', target: first.items[0].ref, kind: 'observation', item: 'B',
      text: '领取器材需完成交接。', basis: [basis.id] }] });
  assert.equal(next.items[0].status, 'saved', JSON.stringify(next.items));
  const composed = next.delta.find(change => change.after?.name === '器材交接').after;
  assert.deepEqual(composed.claims.map(row => row.evidence), [composed.evidence]);
  assert.equal(composed.evidence.length, 1);
  assert.deepEqual(read(fixture, 'B').submissions[0].dependencies, [basis]);
});

test('a lost convention use holds only its group and an earlier save remains recoverable', () => {
  const fixture = setup('convention-groups', ['A', 'B']);
  fixture.task.convention = { pin: 'installed' };
  createTask(fixture.root, fixture.task);
  const history = read(fixture, 'A');
  const use = { receipt: '1'.repeat(64), output: { family: '领用', role: '定位', output: '条款' } };
  const raw = JSON.stringify({ ...JSON.parse(proposal(history, '用途待查').raw), conventionUses: [use] });
  submit(fixture.root, history.task, raw, validate(history, raw), []);
  const harness = writeHarness(fixture, ['A', 'B']);
  let valid = true;
  const load = () => {
    const scope = harness.load();
    const row = scope.histories[0];
    return { ...scope, conventions: { verified: new Set(valid ? [conventionCheckKey(row, use, advance(row).next)] : []) } };
  };
  const note = (item, group) => ({ id: item, op: 'note', item, group, text: item + ' 的后续取证' });
  const write = (request, intents) => writeTask(harness.store, load, { request, at: writeSummary(load()).writeRevision, mode: 'apply', intents });
  const original = write('approved', [note('A')]);
  assert.equal(original.result, 'saved');
  valid = false;
  const recovered = recoverWrite(harness.store, load, 'approved');
  assert.equal(recovered.result, 'saved');
  assert.deepEqual(recovered.items, original.items);
  assert.equal(recovered.continuable, false);
  const separate = write('separate', [note('A'), note('B')]);
  assert.deepEqual(separate.items.map(item => item.status), ['stale_input', 'saved']);
  const joined = write('joined', [note('A', 'joint'), note('B', 'joint')]);
  assert.deepEqual(joined.items.map(item => item.status), ['stale_input', 'blocked']);
  assert.deepEqual(['A', 'B'].map(item => advance(read(fixture, item)).next.revision), [2, 1]);
});

test('a large write report can be summarized and read in exact pages without writing again', t => {
  const root = join(base, 'summary-w');
  const source = join(base, 'summary-input');
  cpSync(build, root, { recursive: true });
  mkdirSync(source);
  writeFileSync(join(source, 'handbook.md'), '# 交接办法\n\n现行条款 1　登记人核对样本编号。\n\n涉及停机的动作仍须向值守人核对。\n');
  for (let index = 0; index < 96; index++) {
    writeFileSync(join(source, `entry-${index}.mjs`),
      `export function dispatch${index}(action, select) { if (action) return select(action); return 'pending'; }\n`);
  }
  const cli = (args, body) => bindLauncher(root, args).run(body === undefined ? undefined : JSON.stringify(body));
  assert.equal(cli(['init', '--config-file', '-', '--apply'], {
    format: 1, sources: [{ id: 'manual', kind: 'directory', root: source }],
  }).result, 'applied');
  const { workspace, task, next: { item } } = bindLauncher(root, ['build', '--source', 'manual', '--goal-file', '-']).run('核对交接');
  const readLine = lines => cli(['read', task, '--item', item, '--source', 'manual', '--path', 'handbook.md', '--lines', lines]);
  const proof = readLine('3-3');
  const claim = { subject: 'sample', kind: 'observation', scope: '交接', evidence: [proof.evidence] };
  const field = value => ({ ...claim, form: 'field', text: value, detail: { name: '登记角色', value } });
  const object = subject => ({ ...claim, subject, form: 'object', text: '交接凭据', detail: { type: 'Capability', name: '交接凭据',
    identity: { namespace: 'summary-fixture', key: subject, period: '1' } } });
  const seeded = cli(['submit', task, '--item', item, '--file', '-'], { workspace, task, item, input: proof.input, revision: 0,
    claims: [object('sample'), object('archive'), field('库管'), field('值守')],
  });
  assert.equal(seeded.revision, 1);
  const request = { request: 'large-write', at: cli(['review', task, '--summary']).writeRevision, mode: 'apply', intents: [
    { id: 'saved-note', op: 'note', item, text: '登记人核对样本编号。', basis: [proof.evidence] },
    { id: 'same-name', op: 'rename', item, target: '交接凭据', name: '订正名称', basis: [proof.evidence] },
  ] };
  const write = ['write', task, '--request-file', '-'];
  const recover = ['write', task, '--recover', request.request];
  const previewRequest = { ...request, mode: 'preview' };
  const preview = cli([...write, '--summary'], previewRequest);
  assert.equal(preview.result, 'preview');
  assert.equal(preview.saved, false);
  const previewPage = cli([...write, '--section', '/gaps', '--at', preview.writeDetails.revision, '--page-size', '2'], previewRequest);
  assert.equal(previewPage.writeDetails.total, preview.gapCount);
  assert.equal(previewPage.writeDetails.records.length, 2);
  assert.throws(() => cli([...write, '--section', '/gaps'], request), { result: 'invalid_arguments' });
  assert.equal(readWrite(root, workspace, task, request.request), undefined);
  assert.equal(cli(['resume', task, '--item', item]).next.revision, 1);

  const accepted = spawnSync(process.execPath, [join(root, 'kit/cli/kb.mjs'), root, ...write, '--summary', '--json'],
    { cwd: base, input: JSON.stringify(request), encoding: 'utf8', timeout: 30_000 });
  assert.ifError(accepted.error);
  assert.equal(accepted.status, 0, accepted.stderr || accepted.stdout);
  const saved = JSON.parse(accepted.stdout);
  assert.equal(saved.result, 'partial');
  assert.equal(saved.saved, true);
  assert.equal(saved.hasGaps, true);
  assert.equal(saved.itemCounts.saved, 1);
  const ambiguous = saved.items[0];
  assert.equal(ambiguous.id, 'same-name');
  assert.equal(ambiguous.status, 'ambiguous');
  assert.ok(ambiguous.reason);
  assert.equal(ambiguous.choiceCount, 2);
  assert.equal(saved.replay, false);
  const original = cli(recover);
  assert.deepEqual(original.original, request);
  assert.ok(original.groups.length && original.checks && original.changes.conflicts.length);
  assert.equal(original.gaps.length, saved.gapCount);
  assert.ok(original.gaps.length > 200);
  const summaryBytes = Buffer.byteLength(accepted.stdout);
  const fullBytes = Buffer.byteLength(JSON.stringify(original));
  assert.ok(summaryBytes < fullBytes / 10);
  t.diagnostic(`96 source programs: ${original.gaps.length} gaps, ${fullBytes} bytes full, ${summaryBytes} bytes on stdout`);
  const exact = saved.writeDetails.revision;
  const choices = cli([...recover, '--section', `/items/${ambiguous.index}/choices`, '--at', exact]);
  assert.deepEqual(choices.writeDetails.records.map(row => row.value), original.items[ambiguous.index].choices);
  const replay = cli([...write, '--summary'], request);
  assert.equal(replay.writeDetails.revision, exact);
  assert.equal(replay.replay, true);
  assert.equal(cli([...recover, '--summary']).writeDetails.revision, exact);

  const pageArgs = [...recover, '--section', '/gaps', '--at', exact, '--page-size', '2'];
  const first = cli(pageArgs).writeDetails;
  assert.deepEqual(first.records.map(row => row.value), original.gaps.slice(0, 2));
  const second = cli([...pageArgs, '--cursor', first.nextCursor]).writeDetails;
  assert.deepEqual(second.records.map(row => row.value), original.gaps.slice(2, 4));
  const finalGap = cli([...recover, '--section', '/gaps/' + (saved.gapCount - 1), '--at', exact]);
  assert.equal(finalGap.writeDetails.records.map(row => row.value).join(''), original.gaps.at(-1));
  const conflicts = cli([...recover, '--section', '/changes/conflicts', '--at', exact]);
  assert.deepEqual(conflicts.writeDetails.records.map(row => row.value), original.changes.conflicts);
  assert.equal(saved.writeDetails.sections.find(row => row.section === '/changes/conflicts').total, original.changes.conflicts.length);
  assert.equal(cli([...recover, '--section', '/original/request', '--at', exact]).writeDetails.records[0].value, request.request);
  assert.throws(() => cli([...write, '--section', '/gaps', '--at', preview.writeDetails.revision], previewRequest), { result: 'stale_input' });
  assert.equal(cli(['resume', task, '--item', item]).next.revision, 2);
  assert.match(cli(['read', task, '--result', item, '--revision', '2']).content.decisions[0].reason, /登记人/);
  readLine('5-5');
  assert.throws(() => cli([...pageArgs, '--cursor', first.nextCursor]), { result: 'stale_input' });
  assert.equal(cli(['resume', task, '--item', item]).next.revision, 2);
});

test('the managed workspace rechecks writing, receipt recovery and the exact prepared patch', async () => {
  const root = join(base, 'managed-write');
  const source = join(base, 'managed-input');
  const knowledge = join(base, 'managed-k');
  cpSync(build, root, { recursive: true });
  mkdirSync(source);
  mkdirSync(knowledge);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name) && !name.startsWith('GIT_CONFIG_')) delete env[name];
  execFileSync('git.exe', ['init', '-q', '-b', 'main', '--template='], { cwd: knowledge, env });
  writeFileSync(join(source, 'handbook.md'), '# 发放办法\n\n现行条款 1　窗口核对领取资格。\n');
  writeFileSync(join(source, 'returns.md'), '# 归还办法\n\n现行条款 2　值班人核对归还记录。\n');
  const cli = (args, input) => bindLauncher(root, args).run(input);
  const config = {
    format: 1, sources: [{ id: 'manual', kind: 'directory', root: source }],
    knowledge: { id: 'test-k', root: knowledge, ref: 'refs/heads/main' },
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'test-k', period: 'initial' } },
  };
  assert.equal(cli(['init', '--config-file', '-', '--apply'], JSON.stringify(config)).result, 'applied');
  const { task, next, items } = cli(['build', '--source', 'manual', '--goal-file', '-'], '核对发放与归还');
  const unvisited = items.filter(item => item.item !== next.item).map(item =>
    cli(['resume', task, '--item', item.item]).next).find(step => step?.evidence.length);
  assert.ok(unvisited, 'the actual scan should have another work item with verified evidence');
  const second = unvisited.item;
  let granted = true;
  let deniedItem;
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  const managed = assembleManagedWorkspace(root, undefined, { select: inactive, recheck: inactive }, {
    conventionWorkspaceV: 1,
    grant: (pin, purpose) => purpose === 'investigate' || granted && pin.item !== deniedItem && purpose === 'review' ?
      { actor: 'writer', scope: 'warehouse/' + pin.item } : undefined,
  });
  assert.ok(cli(['doctor']).capabilities.includes('write'));
  const summary = await managed.run(['review', task, '--summary']);
  assert.equal(typeof summary.writeRevision, 'string');
  const draft = await managed.run(['write', task, '--draft', '--item', second]);
  assert.equal(draft.at, summary.writeRevision);
  assert.ok(Array.isArray(draft.observations));
  const badRequest = { request: 'bad-target', at: summary.writeRevision, mode: 'apply',
    intents: [{ id: 'unknown', op: 'replace', item: second, target: '未登记的目标', text: '订正' }] };
  const failed = await managed.write(task, badRequest, { summary: true });
  assert.equal(failed.result, 'blocked');
  assert.equal(failed.saved, false);
  assert.equal(failed.items[0].item, undefined);
  const failedItems = await managed.run(['write', task, '--recover', badRequest.request,
    '--section', '/items', '--at', failed.writeDetails.revision]);
  assert.equal(failedItems.writeDetails.records[0].value.id, 'unknown');
  const failedGaps = await managed.recoverWrite(task, badRequest.request, { section: '/gaps', at: failed.writeDetails.revision });
  assert.equal(failedGaps.writeDetails.total, failed.gapCount);
  assert.equal(cli(['resume', task, '--item', second]).next.revision, 0);

  deniedItem = second;
  await assert.rejects(managed.recoverWrite(task, badRequest.request, { section: '/items', at: failed.writeDetails.revision }),
    { result: 'out_of_scope' });
  const denied = await managed.write(task, { ...badRequest, request: 'not-granted-at-write' }, { summary: true });
  assert.equal(denied.result, 'blocked');
  const withoutGrant = await managed.recoverWrite(task, 'not-granted-at-write', { at: denied.writeDetails.revision, section: '/gaps' });
  assert.ok(withoutGrant.writeDetails.records.some(row => row.value.includes('只核对已载入且获准')));
  assert.equal(JSON.stringify(withoutGrant).includes(unvisited.evidence[0]), false);
  deniedItem = undefined;
  const request = { request: 'managed', at: summary.writeRevision, mode: 'apply',
    intents: [{ id: 'n', op: 'note', item: next.item, text: '紧急时用途待核' }] };
  const saved = await managed.write(task, request);
  const scopeNotice = '本回执只核对已载入且获准的工作项，全任务请看 review';
  assert.equal(saved.items[0].status, 'saved');
  assert.ok(saved.gaps.includes(scopeNotice));
  assert.equal(JSON.stringify(saved).includes(unvisited.evidence[0]), false);
  const untouched = await managed.write(task, { request: 'untouched', at: saved.revision, mode: 'apply',
    intents: [{ id: 'n', op: 'note', item: second, text: '归还记录待进一步核实', basis: [unvisited.evidence[0]] }] });
  assert.equal(untouched.items[0].status, 'saved');
  assert.equal(untouched.groups[0].steps[0].revision, 1);
  const compact = await managed.recoverWrite(task, 'untouched', { summary: true });
  assert.equal(compact.itemCounts.saved, 1);
  const reapplied = await managed.write(task, { request: 'untouched', at: saved.revision, mode: 'apply',
    intents: [{ id: 'n', op: 'note', item: second, text: '归还记录待进一步核实', basis: [unvisited.evidence[0]] }] }, { summary: true });
  assert.equal(reapplied.replay, true);
  assert.equal(reapplied.writeDetails.revision, compact.writeDetails.revision);
  const detail = await managed.run(['write', task, '--recover', 'untouched', '--section', '/items', '--at', compact.writeDetails.revision]);
  assert.deepEqual(detail.writeDetails.records.map(row => row.value), untouched.items);
  assert.equal((await managed.run(['write', task, '--recover', 'managed'])).result, 'saved');
  deniedItem = second;
  await assert.rejects(managed.recoverWrite(task, 'untouched'), { result: 'out_of_scope' });
  await assert.rejects(managed.recoverWrite(task, 'untouched', { summary: true }), { result: 'out_of_scope' });
  await assert.rejects(managed.recoverWrite(task, 'untouched', { section: '/items', at: compact.writeDetails.revision }), { result: 'out_of_scope' });
  const scoped = await managed.recoverWrite(task, 'managed');
  assert.equal(scoped.result, 'saved');
  assert.ok(scoped.gaps.includes(scopeNotice));
  assert.equal(JSON.stringify(scoped).includes(unvisited.evidence[0]), false);
  assert.doesNotMatch(JSON.stringify(scoped), /归还记录待进一步核实/);
  deniedItem = undefined;
  const historical = ['read', task, '--result', next.item, '--revision', '1'];
  assert.equal((await managed.run(historical)).content.unknown[0], request.intents[0].text);
  granted = false;
  await assert.rejects(managed.write(task, request), { result: 'out_of_scope' });
  await assert.rejects(managed.recoverWrite(task, request.request), { result: 'out_of_scope' });
  await assert.rejects(managed.draftWrite(task), { result: 'out_of_scope' });
  await assert.rejects(managed.run(historical), { result: 'out_of_scope' });
  await assert.rejects(managed.run(['review', task, '--summary']), { result: 'out_of_scope' });
  granted = true;
  const proof = cli(['read', task, '--item', next.item, '--source', 'manual', '--path', 'handbook.md', '--lines', '3-3']);
  const local = cli(['review', task, '--summary']);
  const add = JSON.stringify({ request: 'record', at: local.writeRevision, mode: 'apply',
    intents: [{ id: 'record', op: 'object', name: '资格核对', type: 'Capability', basis: [proof.evidence] }] });
  const written = cli(['write', task, '--request-file', '-'], add);
  assert.equal(written.items[0].status, 'saved', JSON.stringify(written.items));
  const prepared = cli(['prepare', task]);
  assert.equal(prepared.result, 'prepared');
  assert.equal((await managed.beforeMerge(task, prepared.key)).patch, prepared.patch);
  appendFileSync(join(root, prepared.patch), '\n# late edit\n');
  await assert.rejects(managed.beforeMerge(task, prepared.key), { result: 'stale_input' });
  assert.equal(cli(['init', '--config-file', '-', '--apply'], JSON.stringify({ ...config, authoring: null })).result, 'applied');
  assert.equal(cli(['doctor']).authoring.identity, null);
  for (const receipt of [cli(['write', task, '--recover', 'record']), cli(['write', task, '--request-file', '-'], add)]) {
    assert.equal(receipt.result, 'saved');
    assert.deepEqual(receipt.items, written.items);
    assert.equal(receipt.continuable, false);
  }
});

test('a failed middle insert rolls back revisions and receipt, then a new process can retry', () => {
  const fixture = setup('rollback');
  createTask(fixture.root, fixture.task);
  const rows = ['A', 'B', 'C'].map(item => read(fixture, item));
  const request = batch(fixture, 'write-3', [group('all', rows)]);
  inspectDb(fixture, db => db.exec(`CREATE TRIGGER fail_middle BEFORE INSERT ON submissions WHEN NEW.item='B'
    BEGIN SELECT RAISE(ABORT,'fixture failure'); END`));
  assert.throws(() => commitWrite(fixture.root, request), /fixture failure/);
  assert.equal(readWrite(fixture.root, 'warehouse', 'T1', 'write-3'), undefined);
  assert.ok(rows.every(row => read(fixture, row.task.item).submissions.length === 0));
  inspectDb(fixture, db => db.exec('DROP TRIGGER fail_middle'));
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    import { commitWrite } from ${JSON.stringify(modulePath('kit/adapters/workspace/tasks.mjs'))};
    const { root, request } = JSON.parse(readFileSync(0, 'utf8'));
    commitWrite(root, request);
    process.exit(73);
  `], { encoding: 'utf8', input: JSON.stringify({ root: fixture.root, request }) });
  assert.equal(child.status, 73, child.stderr);
  assert.equal(child.stdout, '');
  const saved = readWrite(fixture.root, 'warehouse', 'T1', 'write-3');
  assert.deepEqual(saved.groups[0].steps.map(row => row.revision), [1, 1, 1]);
  assert.deepEqual(commitWrite(fixture.root, request), { receipt: saved, replay: true });
  assert.deepEqual(rows.map(row => read(fixture, row.task.item).submissions.length), [1, 1, 1]);
});

test('write upgrades the legacy single-item tables and keeps the earlier observation and accepted revision', () => {
  const fixture = setup('legacy', ['A']);
  const observation = { id: 'old-evidence', source: 'handbook', path: 'issue.md', version: 'v0', digest: 'a1' };
  const old = proposal({ task: fixture.task, observations: [observation], submissions: [] }, '尚需核对替代入口');
  inspectDb(fixture, db => {
    db.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE observations (task TEXT, id TEXT, data TEXT, PRIMARY KEY(task,id));
      CREATE TABLE submissions (task TEXT, key TEXT, revision INTEGER, raw TEXT, dependencies TEXT, PRIMARY KEY(task,key));`);
    db.prepare('INSERT INTO tasks VALUES (?,?,?)').run('T1', 'warehouse', JSON.stringify(fixture.task));
    db.prepare('INSERT INTO observations VALUES (?,?,?)').run('T1', observation.id, JSON.stringify(observation));
    db.prepare('INSERT INTO submissions VALUES (?,?,?,?,?)').run('T1', old.proposal.key, 1, old.raw, JSON.stringify([observation]));
  });
  const request = batch(fixture, 'legacy-write', [group('read-again', [read(fixture, 'A')])]);
  assert.equal(commitWrite(fixture.root, request).receipt.groups[0].steps[0].revision, 2);
  const current = read(fixture, 'A');
  assert.deepEqual(current.observations, [observation]);
  assert.deepEqual(current.submissions.map(row => row.revision), [1, 2]);
  assert.deepEqual(current.submissions.map(row => row.dependencies), [[observation], [observation]]);
});

test('single-writer migration preserves write receipts and private trial state alongside task revisions', async () => {
  const { trialStore } = await import(modulePath('kit/adapters/workspace/try-read-store.mjs'));
  const fixture = setup('before-move', ['A']);
  const workspace = '065c7fbf-72e0-4e1f-8036-f76b424608bc';
  fixture.task.workspace = workspace;
  const next = join(base, 'after-move');
  cpSync(build, fixture.root, { recursive: true });
  cpSync(build, next, { recursive: true });
  writeFileSync(join(fixture.root, 'kb.workspace.json'), JSON.stringify({ workspace, format: 1, sources: [] }));
  createTask(fixture.root, fixture.task);
  const request = batch(fixture, 'before-move', [group('A', [read(fixture, 'A')])]);
  const { receipt } = commitWrite(fixture.root, request);
  const at = { scope: 'private-reader', revision: 'c1', kind: 'answer', key: 'q1' };
  const answer = { receipt: 'answer-1', contentRevision: 'c1' };
  const key = trialStore(fixture.root).transaction(workspace, 'T1', store => {
    store.save(at, answer);
    return store.key;
  });
  assert.equal(migrate(next, { from: fixture.root, identity: workspace, apply: true, stopped: true, rollback: false }).result, 'migrated');
  assert.deepEqual(commitWrite(next, request), { receipt, replay: true });
  assert.equal(histories(next, workspace, 'T1')[0].submissions.length, 1);
  assert.throws(() => commitWrite(fixture.root, request), { result: 'stale_input' });
  trialStore(next).transaction(workspace, 'T1', store => {
    assert.deepEqual([...store.key], [...key]);
    assert.deepEqual(store.get(at), answer);
  });
});

test('preparation preserves official clauses still in use and holds transitive readers of new changes', () => {
  const page = (id, extra = {}) => ({ id, name: id, type: 'Capability', evidence: [], ...extra });
  const original = page('policy', { claims: [{ id: 'entry' }] });
  const apply = (record, before) => ({ id: record.id, path: record.id + '.md', before, after: record, evidence: [] });
  const prior = [original, page('reader', { claims: [{ id: 'use', depends_on: ['policy/entry'] }] })]
    .map(record => ({ path: record.id + '.md', record }));
  const proposed = [apply(page('policy', { claims: [] }), original), apply(page('new-control')),
    apply(page('new-scenario', { links: [{ to: 'new-control' }] })),
    apply(page('new-rule', { applies_to: 'new-scenario' })), apply(page('independent'))];
  const chosen = selectPreparation(prior, proposed, ['new-control']);
  assert.deepEqual(chosen.eligible.map(row => row.id), ['independent']);
  assert.deepEqual([...chosen.held].sort(), ['new-control', 'new-rule', 'new-scenario', 'policy']);
  assert.deepEqual(chosen.records.find(row => row.id === 'policy'), original);
});

test('preparation keeps unrelated local conditions and premises when a field owner is held', () => {
  const page = (id, extra = {}) => ({ id, name: id, type: 'Capability', evidence: [], ...extra });
  const field = id => ({ id, name: id, kind: 'observation', scope: '旧格式', value: '原值', evidence: [] });
  const owner = page('object.partner', { fields: [field('channel'), field('valid')] });
  const condition = page('rule.channel', { conditions: { channel: { named: ['柜台'] } }, claims: [
    { id: 'choose', when: { channel: '柜台' }, evidence: [] },
  ] });
  const premise = page('rule.valid', { premises: [{ id: 'valid', text: '本页前提' }], claims: [
    { id: 'choose', premises: ['valid'], depends_on: ['valid'], evidence: [] },
  ] });
  const declared = page('object.reader', { claims: [{ id: 'read', depends_on: ['channel'], evidence: [] }] });
  const records = [owner, condition, premise, declared];
  const prior = records.map(record => ({ path: record.id + '.md', record }));
  const proposed = records.map(before => ({ id: before.id, path: before.id + '.md', before,
    after: { ...before, name: before.name + ' 的订正' }, evidence: [] }));
  const chosen = selectPreparation(prior, proposed, [owner.id]);
  assert.deepEqual(chosen.eligible.map(change => change.id), [condition.id, premise.id]);
  assert.deepEqual(chosen.held, new Set([owner.id, declared.id]));
});

test('local identity policy survives parsing and inspection with its registered K', () => {
  const root = join(base, 'policy-w');
  const knowledge = join(base, 'policy-k');
  mkdirSync(root);
  mkdirSync(knowledge);
  const identity = { strategy: 'anchored-local/1', namespace: 'equipment-lab', period: 'initial' };
  const registration = { format: 1, sources: [], knowledge: { id: 'records', root: knowledge, ref: 'refs/heads/main' },
    authoring: { identity } };
  const workspace = '065c7fbf-72e0-4e1f-8036-f76b424608bc';
  const parsed = parseInput(JSON.stringify(registration));
  assert.deepEqual(parseSaved(JSON.stringify({ ...parsed, workspace })).authoring, { identity });
  assert.deepEqual(inspect(root, parsed).mapping.authoring, { identity });
  assert.throws(() => parseInput(JSON.stringify({ ...registration, knowledge: undefined })));
});
