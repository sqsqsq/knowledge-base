import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const parent = resolve(tmpdir());
const base = mkdtempSync(join(parent, 'kb38-incremental-'));
after(() => {
  const local = relative(parent, resolve(base));
  assert.ok(local.startsWith('kb38-incremental-') && !local.includes(sep) && !isAbsolute(local));
  rmSync(base, { recursive: true, force: true });
});
const root = join(base, 'workspace');
const restrictedRoot = join(base, 'restricted-workspace');
const files = join(base, 'source');
mkdirSync(files);
buildWorkspace(root);
cpSync(root, restrictedRoot, { recursive: true });
const kit = name => import(pathToFileURL(join(root, 'kit', name + '.mjs')).href);
const { workspace, parseCommand } = await kit('api/workspace');
const { workspace: production, workspaceContext } = await kit('app/production/workspace');
const { productionRuntime } = await kit('api/production-runtime');
const { incremental } = await kit('app/production/incremental');
const { maxBatchMembers } = await kit('ports/source');

test('a successor resumes its saved links and compares all work after partitioned reuse', () => {
  const source = 'materials';
  const goal = '核对标签登记行为';
  for (let index = 0; index < maxBatchMembers + 1; index++) {
    writeFileSync(join(files, 'note-' + index + '.md'), '# 交接\n\n交接时核对标签。\n');
  }
  writeFileSync(join(files, 'tag.mjs'), 'export function issueTag() { return "ready"; }\n');
  const normal = (args, input) => workspace(root, parseCommand(args), typeof input === 'string' ? input : JSON.stringify(input));
  function rootReceipt(task) {
    const { input, item } = task.next;
    for (const name of ['status', 'resume']) assert.equal(normal([name, task.task]).next.input, input);
    const proof = task.locations.find(row => row.digest);
    assert.ok(proof);
    const read = normal(['read', task.task, '--item', item, '--evidence', proof.id]);
    assert.equal(read.next.input, input);
  }
  function submitRoot(task, unknown) {
    const { item, input, revision } = task.next;
    const accepted = normal(['submit', task.task, '--item', item, '--file', '-'],
      { workspace: task.workspace, task: task.task, item, input, revision, unknown: [unknown] });
    assert.equal(accepted.result, 'accepted');
  }
  normal(['init', '--config-file', '-', '--apply'], { format: 1, sources: [{ id: source, kind: 'directory', root: files }] });
  const build = ['build', '--source', source, '--goal-file', '-'];
  const before = normal(build, goal);
  normal(['resume', before.task, '--uses', 'issueTag']);
  writeFileSync(join(files, 'tag.mjs'), 'export function issueTag() { return "held"; }\n');
  writeFileSync(join(files, 'caller.mjs'), 'export function register() { return issueTag(); }\n');

  const runtime = productionRuntime(root);
  const state = runtime.production.state;
  const workspaceId = workspaceContext(runtime).current.workspace;
  const scanAt = state.scan;
  const batches = [];
  let pending;
  state.scan = (workspace, task) => {
    const store = scanAt(workspace, task);
    if (task === before.task) {
      const memberScan = store.memberScan;
      return { ...store, memberScan(source, paths) {
        batches.push(paths);
        return memberScan(source, paths);
      } };
    }
    return { ...store, project() {
      pending = task;
      const checkpoint = store.pending()?.state;
      assert.equal(checkpoint?.phase, 'linking');
      assert.ok(checkpoint.cursor > 0);
      throw new Error('interrupt after persisting links');
    } };
  };
  assert.throws(() => production(runtime, parseCommand([...build, '--previous', before.task]), goal), /after persisting links/);
  assert.ok(batches.length > 1 && batches.every(paths => paths.length <= maxBatchMembers));
  assert.ok(batches.flat().every(path => path.startsWith('note-')));
  const found = normal(['status', pending]);
  assert.equal(found.progress.scanned, maxBatchMembers + 3);
  const { stdout, stderr, status, error } = spawnSync(process.execPath,
    [join(root, 'kit/cli/kb.mjs'), root, 'resume', pending, '--json'], { encoding: 'utf8', timeout: 60_000 });
  assert.ifError(error);
  assert.equal(status, 0, stderr);
  const resumed = JSON.parse(stdout);
  assert.equal(resumed.task, pending);
  rootReceipt(resumed);
  assert.equal(resumed.incremental.previous, before.task);
  assert.equal(resumed.incremental.reused.length, maxBatchMembers + 1);
  assert.ok(resumed.incremental.work.some(row => row.reasons.includes('条件或后果变化')));
  assert.ok(resumed.incremental.work.some(row => row.reasons.includes('调用方变化')));
  const { state: stored } = productionRuntime(root).production;
  const old = stored.histories(workspaceId, before.task, undefined, true);
  const next = stored.histories(workspaceId, pending)[0].task;
  assert.equal(next.incremental.work, undefined, 'ordinary history loading does not expand a stored comparison');
  const expected = incremental(old, next, resumed.incremental.reused, [], [], [], []);
  const { gaps: _old, ...complete } = JSON.parse(JSON.stringify(expected));
  const { gaps: _observed, ...projected } = resumed.incremental;
  assert.deepEqual(projected, complete);

  const review = ['review', pending, '--section'];
  const index = normal([...review, '/incremental']).review.records;
  assert.deepEqual(index.find(row => row.key === 'work').detail,
    { section: '/incremental/work', kind: 'array', total: projected.work.length });
  const args = [...review, '/incremental/work', '--page-size', '1'];
  const first = normal(args).review;
  assert.deepEqual(first.records[0].value, projected.work[0]);
  const second = normal([...args, '--cursor', first.nextCursor]).review;
  assert.deepEqual(second.records[0].value, projected.work[1]);
  const nested = normal([...review, '/incremental/work/1']).review.records;
  assert.equal(nested.find(row => row.key === 'previous').value, projected.work[1].previous);
  const summary = normal(['review', pending, '--summary']).review.sections;
  assert.deepEqual(summary.find(section => section.section === '/incremental/work'),
    { section: '/incremental/work', kind: 'array', total: projected.work.length });
  submitRoot(resumed, '恢复后的根工作项仍需核实标签交接。');
  assert.equal(normal(['read', pending, '--item', resumed.next.item, '--source', source, '--path', 'tag.mjs', '--lines', '1-1']).result, 'ok');
  assert.throws(() => normal([...args, '--cursor', first.nextCursor]), { result: 'stale_input' });

  const third = normal([...build, '--previous', pending], goal);
  assert.equal(third.incremental.previous, pending);
  assert.equal(third.incremental.reused.filter(path => path.startsWith(source + '/note-')).length, maxBatchMembers + 1);
  assert.deepEqual(third.incremental.changed, []);
  rootReceipt(third);
  submitRoot(third, '新任务的根工作项仍需实物复核。');

  // Old workspaces stored the complete report directly in the task row.
  const db = new DatabaseSync(join(root, '.kb/tasks.sqlite'));
  try {
    const task = JSON.parse(db.prepare('SELECT data FROM tasks WHERE id=?').get(pending).data);
    db.prepare('UPDATE tasks SET data=? WHERE id=?').run(JSON.stringify({ ...task, incremental: resumed.incremental }), pending);
    db.prepare('DELETE FROM scan_comparison_work WHERE task=?').run(pending);
  } finally {
    db.close();
  }
  const legacy = normal(args).review;
  assert.match(legacy.nextCursor, /^[a-f0-9]{64}\.1$/);
  assert.deepEqual(normal([...args, '--cursor', legacy.nextCursor]).review.records[0].value, projected.work[1]);
  assert.deepEqual(normal(['status', pending]).incremental.work, projected.work);
  const legacyResume = normal(['resume', pending]);
  rootReceipt(legacyResume);
  submitRoot(legacyResume, '旧内嵌报告的根工作项仍需现场核对。');
});

test('another knowledge root does not admit a predecessor from the same workspace and source', () => {
  const source = 'shared-notes';
  const work = restrictedRoot;
  const raw = join(base, 'restricted-source');
  const first = join(base, 'first-knowledge');
  const second = join(base, 'second-knowledge');
  for (const path of [raw, first, second]) mkdirSync(path);
  for (const path of [first, second]) {
    execFileSync('git', ['init', '-q', '-b', 'main', '--template='], { cwd: path,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } });
  }
  writeFileSync(join(raw, 'label.md'), '# 交接位置\n\n标签须按登记核对。\n');
  const normal = (args, input) => workspace(work, parseCommand(args), typeof input === 'string' ? input : JSON.stringify(input));
  normal(['init', '--config-file', '-', '--apply'], { format: 1,
    sources: [{ id: source, kind: 'directory', root: raw }], knowledge: { id: 'knowledge', root: first, ref: 'refs/heads/main' } });
  const build = ['build', '--source', source, '--goal-file', '-'];
  const goal = '核对标签交接';
  const before = normal(build, goal);
  const registration = join(work, 'kb.workspace.json');
  const saved = JSON.parse(readFileSync(registration, 'utf8'));
  const { state } = productionRuntime(work).production;
  assert.equal(resolve(state.histories(before.workspace, before.task)[0].task.knowledge.root), resolve(first));
  // Model the copied workspace's configuration resolving to a second knowledge root.
  writeFileSync(registration, JSON.stringify({ ...saved, knowledge: { ...saved.knowledge, root: second } }));
  assert.equal(resolve(workspaceContext(productionRuntime(work)).check.knowledgeRoot), resolve(second));
  const after = normal([...build, '--previous', before.task], goal);
  assert.equal(after.workspace, before.workspace);
  assert.equal(after.result, 'waiting_for_analysis');
  assert.equal(after.incremental, undefined);
  assert.equal(after.incrementalLimit, '前驱资料受查看范围限制');
  const stored = productionRuntime(work).production.state.histories(after.workspace, after.task)[0].task;
  assert.deepEqual(stored.priorSources?.map(row => row.id), [source]);
  assert.equal(stored.incremental, undefined);
});
