import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

test('root and child inputs keep their exact form through reads, authoring and competing revisions', async t => {
  const temp = resolve(tmpdir());
  const base = mkdtempSync(join(temp, 'kb39-cost-'));
  t.after(() => {
    const local = relative(temp, resolve(base));
    assert.ok(local.startsWith('kb39-cost-') && !local.includes(sep) && !isAbsolute(local));
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const root = join(base, 'workspace');
  const sources = join(base, 'sources');
  const knowledge = join(base, 'knowledge');
  mkdirSync(sources);
  mkdirSync(knowledge);
  buildWorkspace(root);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
  execFileSync('git', ['init', '-q', '-b', 'main', '--template='], { cwd: knowledge, env });
  const name = '展签交接';
  const statement = '展签交接时需要核对原登记。';
  writeFileSync(join(sources, 'intake.md'), '# ' + name + '\n\n' + statement + '\n');
  writeFileSync(join(sources, 'shelf.md'), '# 展签收纳\n\n备用展签另在下层格保存。\n');

  function run(args, body, exit = 0) {
    const result = spawnSync(process.execPath, [join(root, 'kit/cli/kb.mjs'), root, ...args, '--json'], {
      cwd: base, env, encoding: 'utf8', timeout: 30_000,
      input: typeof body === 'string' ? body : JSON.stringify(body),
    });
    assert.ifError(result.error);
    assert.equal(result.status, exit, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  }
  run(['init', '--config-file', '-', '--apply'], { format: 1, sources: [{ id: 'notes', kind: 'directory', root: sources }],
    knowledge: { id: 'practice', root: knowledge, ref: 'refs/heads/main' },
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'practice', period: 'test' } } });
  const built = run(['build', '--source', 'notes', '--goal-file', '-'], '说明展签交接');
  const { task, workspace, next: { item } } = built;
  const kit = name => import(pathToFileURL(join(root, 'kit', name + '.mjs')).href);
  const { productionRuntime } = await kit('api/production-runtime');
  const { canonical, canonicalDigest, digest } = await kit('shared/values');
  const state = productionRuntime(root).production.state;
  const history = work => state.histories(workspace, task, work)[0];
  function exactInput(view) {
    const { task, observations } = view;
    const work = task.scan.items.find(row => row.item === task.item);
    return work ? digest(canonical([task.workspace, task.task, task.version, task.guide, task.knowledge, work, observations,
      ...(task.convention ? [task.convention] : [])])) : canonicalDigest([task, observations]);
  }
  assert.ok(!history(item).task.scan.items.some(row => row.item === item), 'exercise the task root input');
  assert.equal(built.next.input, exactInput(history(item)));
  const originalArgs = ['read', task, '--item', item, '--source', 'notes', '--path', 'intake.md', '--lines', '1-3'];
  const original = run(originalArgs);
  assert.notEqual(original.input, built.next.input);
  assert.equal(original.input, exactInput(history(item)));
  assert.equal(run(['read', task, '--item', item, '--evidence', original.evidence]).input, original.input);
  assert.equal(run([...originalArgs, '--find', '核对']).input, original.input);

  const firstReview = run(['review', task, '--summary']);
  const baseRequest = { request: 'first-record', at: firstReview.writeRevision, intents: [
    { id: 'object', group: 'record', op: 'object', item, type: 'Capability', name, anchor: name, basis: [original.evidence] },
    { id: 'sentence', group: 'record', op: 'claim', item, target: '@object', text: statement, kind: 'observation', basis: [original.evidence] },
  ] };
  const write = (mode, request = baseRequest) => run(['write', task, '--request-file', '-'], { ...request, mode });
  const dry = write('preview');
  assert.equal(dry.result, 'preview');
  assert.ok(dry.items.every(entry => entry.status === 'preview'));
  assert.equal(history(item).submissions.length, 0);
  const saved = write('apply');
  assert.equal(saved.result, 'saved');
  assert.equal(saved.groups[0].steps[0].input, original.input);
  assert.equal(saved.groups[0].steps[0].revision, 1);
  assert.equal(run(['resume', task]).next.input, original.input);
  const recovered = run(['write', task, '--recover', baseRequest.request]);
  assert.deepEqual(recovered.groups, saved.groups);
  assert.equal(recovered.continuable, true);
  assert.equal(write('apply').replay, true);

  const independent = ['resume', task, '--independent', '--request-file', '-'];
  const { source, snapshot, path, version } = original.current.at;
  const independentRead = run(independent, { action: 'read', locations: [{ source, snapshot, path, version, lines: '3-3' }] });
  assert.equal(independentRead.records[0].content, statement);
  assert.ok(!('next' in independentRead) && !('evidence' in independentRead.records[0]));
  assert.equal(run(independent, { action: 'list', source: 'unregistered' }, 3).result, 'out_of_scope');
  assert.equal(history(item).observations.length, 1);

  const child = history(item).task.scan.items.find(row => row.item !== item);
  assert.ok(child);
  const other = run(['read', task, '--item', child.item, '--source', 'notes', '--path', 'shelf.md', '--lines', '3-3']);
  assert.equal(other.input, exactInput(history(child.item)));
  assert.equal(run(['resume', task]).next.input, original.input);
  const competing = run(['submit', task, '--item', item, '--file', '-'],
    { workspace, task, item, input: original.input, revision: 0, unknown: ['这条用途仍待核对。'] }, 4);
  assert.equal(competing.result, 'revision_conflict');
  assert.equal(history(item).submissions.filter(row => row.revision === null).length, 1);

  const added = run(['read', task, '--item', item, '--source', 'notes', '--path', 'shelf.md', '--lines', '3-3']);
  assert.equal(added.input, exactInput(history(item)));
  assert.notEqual(added.input, original.input);
  const obsolete = run(['submit', task, '--item', item, '--file', '-'],
    { workspace, task, item, input: original.input, revision: 1, unknown: ['仍需核对收纳位置。'] }, 4);
  assert.equal(obsolete.result, 'stale_input');
  const later = run(['write', task, '--recover', baseRequest.request]);
  assert.deepEqual(later.groups, saved.groups);
  assert.equal(later.continuable, false);
  assert.equal(history(item).submissions.length, 2);

  await t.test('a bounded root excerpt can be submitted immediately for a file over the parse limit', () => {
    const firstLine = '# 展签长册';
    const bytes = firstLine + '\n' + 'x'.repeat(2 * 1024 * 1024) + '\n';
    writeFileSync(join(sources, 'big.md'), bytes);
    const built = run(['build', '--source', 'notes', '--goal-file', '-'], '核对展签长册首行');
    const { task, workspace, next: { item } } = built;
    assert.ok(!state.histories(workspace, task, item)[0].task.scan.items.some(row => row.item === item));
    const excerpt = run(['read', task, '--item', item, '--source', 'notes', '--path', 'big.md', '--lines', '1-1']);
    assert.equal(excerpt.content, firstLine);
    assert.equal(excerpt.version, digest(bytes));
    const saved = run(['submit', task, '--item', item, '--file', '-'],
      { workspace, task, item, input: excerpt.input, revision: 0, unknown: ['长册其余内容仍待核对。'] });
    assert.equal(saved.result, 'accepted');
    assert.equal(saved.revision, 1);
    const stored = state.histories(workspace, task, item)[0];
    assert.equal(excerpt.input, exactInput(stored));
    assert.equal(run(['resume', task]).next.input, excerpt.input);
  });
});
