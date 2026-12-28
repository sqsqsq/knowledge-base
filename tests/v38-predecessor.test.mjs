import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const parent = resolve(tmpdir());
const base = mkdtempSync(join(parent, 'kb38-predecessor-'));
after(() => {
  const local = relative(parent, resolve(base));
  assert.ok(local.startsWith('kb38-predecessor-') && !local.includes(sep) && !isAbsolute(local));
  rmSync(base, { recursive: true, force: true });
});
const root = join(base, 'workspace');
const source = join(base, 'source');
const knowledge = join(base, 'knowledge');
const hooks = join(base, 'hooks');
for (const path of [source, knowledge, hooks]) mkdirSync(path);
buildWorkspace(root);
const kit = name => import(pathToFileURL(join(root, 'kit', name + '.mjs')).href);
const { parseCommand, workspace } = await kit('api/workspace');
const { authorCheckFrame } = await kit('api/use-check-frame');
const { productionRuntime } = await kit('api/production-runtime');
const { assembleManagedWorkspace } = await kit('api/managed-workspace');
const { renderRecord } = await kit('knowledge/format');
const { storedEvidence } = await kit('knowledge/merge');

const contents = 'Export label\nA checked parcel gets a paper label.\nInspect the shelf after printing.\n';
const title = 'Checked parcel paper label';
const goal = 'Explain the paper label for a checked parcel';
const path = 'labels.txt';
const id = 'stockroom';
const access = { scope: 'author_check', original: true };
const config = { format: 1, knowledge: { id: 'shared', root: '../knowledge', ref: 'refs/heads/main' },
  sources: [{ id, kind: 'directory', root: '../source' }] };
const gitAt = (repo, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.hooksPath=' + hooks, ...args], { cwd: repo,
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } });
const git = (...args) => gitAt(knowledge, ...args);
const run = (args, input) => workspace(root, parseCommand(args), typeof input === 'string' ? input : JSON.stringify(input));
const build = previous => run(['build', '--source', id, '--goal-file', '-', ...previous ? ['--previous', previous] : []], goal);
const readArgs = (task, lines, item = task.next.item) => ['read', task.task, '--item', item, '--source', id, '--path', path, '--lines', lines];
const read = (task, lines, item) => run(readArgs(task, lines, item));
const raw = reply => ({ id: reply.evidence, ...reply.verified });

test('a successor can locate only exact formal observations from its authorized predecessor', async t => {
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  git('commit', '-qm', 'Open isolated knowledge branch', '--allow-empty');
  writeFileSync(join(source, path), contents);
  writeFileSync(join(source, 'notes.txt'), 'The shelf has a local inspection sheet.\n');
  assert.equal(run(['init', '--config-file', '-', '--apply'], config).result, 'applied');
  const before = build();
  const basis = read(before, '2-2');
  const other = read(before, '3-3');
  const work = before.items.find(row => row.item !== before.next.item);
  assert.ok(work);
  const workRead = read(before, '1-1', work.item);
  assert.equal(basis.result, 'ok');
  assert.equal(other.result, 'ok');
  const selected = storedEvidence(raw(basis));
  const unpublished = storedEvidence(raw(other));
  const selectedWork = storedEvidence(raw(workRead));
  mkdirSync(join(knowledge, 'kb'));
  for (const row of [selected, selectedWork,
    { id: 'object.label', type: 'Capability', name: title, evidence: [selected.id, selectedWork.id] }]) {
    writeFileSync(join(knowledge, 'kb', row.id + '.md'), renderRecord(row));
  }
  git('add', '--', 'kb');
  git('commit', '-qm', 'Adopt the label reference');
  const successor = build(before.task);
  const runtime = productionRuntime(root);
  const histories = runtime.production.state.histories;
  runtime.production.state.histories = (workspace, task, ...rest) => {
    assert.notEqual(task, before.task, 'predecessor scanning and history hydration are unnecessary');
    return histories(workspace, task, ...rest);
  };
  const frame = authorCheckFrame(root, runtime, successor.task, access);
  assert.ok([...frame.beforeView().projectedMembers()].some(row => row.member.id === selected.id),
    'the formal evidence is actually visible from the successor');
  const wanted = new Set([selected.id, selectedWork.id, unpublished.id, `${successor.knowledge.commit}/${selected.id}`]);
  const originalRead = runtime.production.sources.read;
  runtime.production.sources.read = () => assert.fail('the lookup does not read or register current source bytes');
  const recordedTask = runtime.production.state.recordedTask;
  let readingPredecessor = false;
  runtime.production.state.recordedTask = (workspace, task, read) => recordedTask(workspace, task, (header, observations) => {
    readingPredecessor = true;
    try {
      return read(header, observations);
    } finally {
      readingPredecessor = false;
    }
  });
  const originalScan = runtime.production.state.scan;
  const pointQueries = [];
  runtime.production.state.scan = (workspace, task) => {
    const scan = originalScan(workspace, task);
    const member = scan.member;
    scan.member = (source, path) => {
      assert.equal(readingPredecessor, false, 'a frozen member lookup must not nest under the observation reader');
      pointQueries.push({ task, source, path });
      return member(source, path);
    };
    return scan;
  };
  const found = frame.predecessorEvidence(wanted);
  runtime.production.sources.read = originalRead;
  runtime.production.state.recordedTask = recordedTask;
  runtime.production.state.scan = originalScan;
  assert.deepEqual(pointQueries, [before.task, successor.task].map(task => ({ task, source: id, path })));
  assert.deepEqual(found, new Map([[selected.id, raw(basis)], [selectedWork.id, raw(workRead)]]));
  assert.throws(() => run(['read', successor.task, '--item', successor.next.item, '--evidence', basis.evidence]),
    { result: 'invalid_arguments' });
  const current = read(successor, '2-2');
  assert.equal(current.version, basis.version);
  assert.equal(current.digest, basis.digest);
  assert.notEqual(current.evidence, basis.evidence);

  await t.test('managed review does not grant either task or work-item investigation', async () => {
    const granted = { actor: 'fixture-author', scope: 'review-and-investigate' };
    const checked = [];
    const inactive = () => ({ status: 'raw', reason: 'inactive' });
    const managed = assembleManagedWorkspace(root, undefined, { select: inactive, recheck: inactive }, {
      conventionWorkspaceV: 1,
      grant(pin, operation) {
        if (pin.task === before.task && operation === 'investigate') {
          checked.push(pin.item);
          if (pin.item === work.item) return undefined;
        }
        return granted;
      },
    });
    assert.equal((await managed.run(['try-read', successor.task, '--check'])).result, 'ok');
    assert.ok(checked.includes(before.next.item) && checked.includes(work.item));
    await assert.rejects(managed.run(readArgs(before, '1-1', work.item)), { result: 'out_of_scope' });
    const grant = { ...granted, original: true, managed: true, predecessor: { task: before.task, scope: 'older' } };
    const pins = override => authorCheckFrame(root, runtime, successor.task, override).predecessorEvidence(wanted);
    assert.deepEqual([...pins(grant)], [], 'review-only predecessor');
    const permitted = { ...grant, predecessor: { ...grant.predecessor, original: true } };
    assert.deepEqual(pins(permitted), new Map([[selected.id, raw(basis)]]));
    assert.deepEqual([...pins({ ...permitted, original: false })], [], 'review-only successor');
    assert.deepEqual([...pins({ ...permitted, items: [successor.next.item] })], [], 'restricted successor');
    assert.deepEqual(pins({ ...permitted, predecessor: { ...permitted.predecessor,
      originalItems: [{ item: work.item, scope: granted.scope }] } }), found);
  });

  await t.test('a content change retains its old position, but another file is not the old member', () => {
    assert.equal(authorCheckFrame(root, runtime, build().task, access).predecessorEvidence(wanted).size, 0);
    writeFileSync(join(source, path), contents + 'A shift log has been added.\n');
    const changed = build(before.task);
    const changedFrame = authorCheckFrame(root, runtime, changed.task, access);
    assert.deepEqual(changedFrame.predecessorEvidence(wanted), found);
    const readChanged = read(changed, '2-2');
    assert.notEqual(readChanged.version, basis.version);
    assert.equal(readChanged.digest, basis.digest);
    renameSync(join(source, path), join(source, 'moved.txt'));
    const moved = build(before.task);
    assert.equal(authorCheckFrame(root, runtime, moved.task, access).predecessorEvidence(wanted).size, 0);
  });
});

test('Git predecessor evidence requires current access to the original commit', async t => {
  const work = join(base, 'git-workspace');
  const repo = join(base, 'git-source');
  const target = join(base, 'git-knowledge');
  mkdirSync(repo);
  mkdirSync(target);
  buildWorkspace(work);
  for (const directory of [repo, target]) gitAt(directory, 'init', '-q', '-b', 'main', '--template=' + hooks);
  gitAt(target, 'commit', '-qm', 'Start a knowledge branch', '--allow-empty');
  const goal = '说明展签交接';
  const text = '换过展签后复核登记顺序。';
  const body = '交接登记\n' + text + '\n';
  writeFileSync(join(repo, path), body);
  gitAt(repo, 'add', '--', path);
  gitAt(repo, 'commit', '-qm', 'Initial procedure');
  const commitA = gitAt(repo, 'rev-parse', 'HEAD').toString().trim();
  let withdrawn = false;
  const ports = { version: 'predecessor-commit-fixture', source: ({ commit }) =>
    withdrawn && commit === commitA ? undefined : { version: 'same-member-scope', paths: [path] } };
  const act = (args, input) => workspace(work, parseCommand(args), typeof input === 'string' ? input : JSON.stringify(input), ports);
  act(['init', '--config-file', '-', '--apply'], { format: 1,
    knowledge: { id: 'shared', root: target, ref: 'refs/heads/main' }, sources: [{ id, kind: 'git', root: repo }] });
  const build = extra => act(['build', '--source', id, '--goal-file', '-', ...extra], goal);
  const before = build([]);
  const original = act(readArgs(before, '2-2'));
  assert.equal(original.version, commitA);
  const formal = storedEvidence(raw(original));
  mkdirSync(join(target, 'kb'));
  for (const row of [formal, { id: 'object.sign', type: 'Capability', name: '展签交接', evidence: [],
    fields: [{ id: 'register', name: '登记顺序', value: '换签后核对', kind: 'observation', scope: '交接',
      text, evidence: [formal.id] }] }]) writeFileSync(join(target, 'kb', row.id + '.md'), renderRecord(row));
  gitAt(target, 'add', '--', 'kb');
  gitAt(target, 'commit', '-qm', 'Adopt the procedure reference');
  writeFileSync(join(repo, path), body + '补记交接日期。\n');
  gitAt(repo, 'add', '--', path);
  gitAt(repo, 'commit', '-qm', 'Add a note outside the cited excerpt');
  const commitB = gitAt(repo, 'rev-parse', 'HEAD').toString().trim();
  assert.notEqual(commitA, commitB);
  const next = build(['--previous', before.task]);
  const check = ['try-read', next.task, '--check'];
  const page = at => act([...check, '--section', '/items', '--page-size', '20', '--request-file', '-'], { at });
  const at = next.useCheck.at;
  const previous = page(at).review.records.find(({ value }) => value.after?.predecessorEvidence === formal.id)?.value;
  assert.equal(previous?.after.versionStatus, 'changed_same_fragment');
  assert.equal(previous?.position.version, commitB);
  const replayArgs = [...check, '--request-file', '-'];
  const receipt = { at, requestId: 'read-with-commit-grant' };
  assert.equal(act(replayArgs, receipt).useCheck.at, at);
  withdrawn = true;

  await t.test('old commit withdrawal hides the old position during a new check', () => {
    const frame = authorCheckFrame(work, productionRuntime(work, ports), next.task, access);
    assert.equal(frame.predecessorEvidence(new Set([formal.id])).size, 0);
    assert.throws(() => act(readArgs(before, '2-2')), { result: 'out_of_scope' });
    const current = act(readArgs(next, '2-2'));
    assert.equal(current.version, commitB);
    assert.equal(current.digest, original.digest);
  });
  await t.test('stored detail and exact replay recheck the old commit grant', () => {
    assert.throws(() => page(at), { result: 'out_of_scope' });
    assert.throws(() => act(replayArgs, receipt), { result: 'out_of_scope' });
    const refreshed = act(check).useCheck;
    assert.notEqual(refreshed.at, at);
    assert.ok(page(refreshed.at).review.records.every(({ value }) => !value.after?.predecessorEvidence));
  });
});
