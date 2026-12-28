import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const parent = resolve(tmpdir());
const sandbox = mkdtempSync(join(parent, 'kb37-scoped-'));
after(() => {
  const path = relative(parent, resolve(sandbox));
  assert.ok(path.startsWith('kb37-scoped-') && !path.includes(sep) && !isAbsolute(path));
  rmSync(sandbox, { force: true, recursive: true });
});
const root = join(sandbox, 'workspace');
buildWorkspace(root);
const kit = filename => import(pathToFileURL(join(root, 'kit', filename)));
const { maxBatchMembers } = await kit('ports/source.mjs');
const hook = new URL('./fixtures/p5w-read-counter.mjs', import.meta.url).href;
const ROUTE = [
  'export function route(sheet) {',
  '  if (sheet.remote) {',
  '    sheet.place = "rack";',
  '    sheet.ticket = "digital";',
  '  } else {',
  '    sheet.place = "desk";',
  '    sheet.ticket = "paper";',
  '  }',
  '  handOff(sheet.place, sheet.ticket);',
  '  return "recorded";',
  '}',
].join('\n');
const FULL = '1-11';
const FIRST_BRANCH = '2-4';
function run(args, input, code=0) {
  const result = spawnSync(process.execPath, ['--import', hook, join(root, 'kit/cli/kb.mjs'), root, ...args, '--json'],
    { cwd: sandbox, input: typeof input === 'string' ? input : JSON.stringify(input),
      encoding: 'utf8', timeout: 60_000, maxBuffer: 6 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stdout + result.stderr);
  const trace = result.stderr.split(/\r?\n/).find(line => line.startsWith('P5W_READS '));
  return { response: JSON.parse(result.stdout), loaded: JSON.parse(trace.slice('P5W_READS '.length)) };
}

test('scoped reads recover the target excerpt within one additional indexed partition', () => {
  const first = join(sandbox, 'first');
  const second = join(sandbox, 'second');
  mkdirSync(first);
  mkdirSync(second);
  const home = '00-process.mjs';
  const remote = 'zz-route.mjs';
  const dispatch = 'lane.py';
  writeFileSync(join(first, home), 'export function start() { return "ready"; }\n');
  writeFileSync(join(first, remote), ROUTE);
  writeFileSync(join(second, home), ROUTE);
  writeFileSync(join(second, dispatch), [
    'def select_dispatch(lane):',
    '    if lane == "reserve-only":',
    '        audit(lane)',
    '        return "routed"',
    '    if lane == "regular":',
    '        return "general"',
    '    return "unassigned"',
  ].join('\n'));
  for (let index = 0; index < maxBatchMembers; index++)
    writeFileSync(join(first, 'memo-' + index.toString().padStart(3, '0') + '.txt'), 'Source note\n');

  assert.equal(run(['init', '--config-file', '-', '--apply'], { format: 1, sources: [
    { id: 'first', kind: 'directory', root: first }, { id: 'second', kind: 'directory', root: second },
  ] }).response.result, 'applied');
  const build = run(['build', '--source', 'first', '--source', 'second', '--goal-file', '-'],
    'Check both paths to the handoff').response;
  function work(source, path) {
    const exit = build.inventory.find(row => row.kind === 'exit' && row.source === source && row.path === path);
    return build.items.find(item => item.rows.includes(exit.id)).item;
  }
  const start = work('first', home);
  const originalInventory = run(['resume', build.task, '--item', start]).response.inventory;
  function read(item, source, path, lines = FULL, options=[]) {
    return run(['read', build.task, '--item', item, '--source', source, '--path', path, '--lines', lines, ...options]);
  }

  for (const [source, path] of [['second', home], ['first', remote]]) {
    const owned = read(work(source, path), source, path);
    assert.equal(owned.response.result, 'ok');
    assert.ok(owned.response.current.exits.total >= 2);
    assert.deepEqual(owned.loaded, { chunks: 1, writes: 0 });
    assert.equal(run(['read', build.task, '--item', start, '--evidence', owned.response.evidence],
      undefined, 2).response.result, 'invalid_arguments');

    const visiting = read(start, source, path);
    assert.equal(visiting.response.result, 'ok');
    for (const key of ['content', 'version', 'digest', 'evidence']) assert.equal(visiting.response[key], owned.response[key]);
    assert.deepEqual(visiting.response.current.parsed, owned.response.current.parsed);
    assert.deepEqual(visiting.response.current.exits, owned.response.current.exits);
    assert.deepEqual(visiting.response.current.probes, owned.response.current.probes);
    assert.deepEqual(visiting.loaded, { chunks: 2, writes: 0 });

    const replay = run(['read', build.task, '--item', start, '--evidence', visiting.response.evidence]);
    assert.deepEqual(replay.response.current, visiting.response.current);
    assert.deepEqual(replay.loaded, { chunks: 2, writes: 0 });
    const narrow = read(start, source, path, FIRST_BRANCH).response;
    assert.equal(narrow.current.exits.total, 0);
    for (const probe of narrow.current.probes ?? []) for (const site of probe.probe.sites) {
      const [start, end] = site.lines.split('-').map(Number);
      assert.ok(start >= 2 && end <= 4);
    }
    const resultOnly = read(start, source, path, '10-10').response.current.exits;
    assert.ok(resultOnly.total > 0);
    assert.ok(resultOnly.records.every(exit => !exit.effects && !exit.operations && !exit.conditions?.length));
    const independent = read(start, source, path, FIRST_BRANCH, ['--independent']);
    assert.equal(independent.response.current, undefined);
    assert.deepEqual(independent.loaded, { chunks: 1, writes: 0 });
  }

  const fullDispatch = read(start, 'second', dispatch, '1-7').response.current;
  assert.equal(fullDispatch.exits.records.find(exit => exit.line === 4)?.entry, 'select_dispatch/reserve-only');
  assert.ok(fullDispatch.limits.records.some(limit => limit.affects === 'select_dispatch/reserve-only'));
  const visibleBranch = read(start, 'second', dispatch, '1-4').response.current;
  assert.equal(visibleBranch.exits.records[0].entry, 'select_dispatch/reserve-only');
  assert.doesNotMatch(JSON.stringify(visibleBranch), /regular/);
  const returnOnly = read(work('second', dispatch), 'second', dispatch, '4-4').response.current;
  assert.equal(returnOnly.exits.records[0].resolvedReturn, 'routed');
  assert.doesNotMatch(JSON.stringify(returnOnly), /select_dispatch|reserve-only/);
  const partial = read(start, 'second', dispatch, '3-4').response;
  assert.equal(partial.current.exits.records[0].resolvedReturn, 'routed');
  assert.ok(partial.current.limits.records.length > 0);
  assert.doesNotMatch(JSON.stringify(partial.current), /select_dispatch|reserve-only/);
  const repeated = run(['read', build.task, '--item', start, '--evidence', partial.evidence]).response;
  assert.deepEqual(repeated.current, partial.current);

  const resumed = run(['resume', build.task, '--item', start]);
  assert.deepEqual(resumed.response.inventory, originalInventory);
  assert.deepEqual(resumed.loaded, { chunks: 1, writes: 0 });
  const denied = run(['read', build.task, '--item', start, '--source', 'second', '--path', '../00-process.mjs'], undefined, 3);
  assert.equal(denied.response.result, 'out_of_scope');
  assert.deepEqual(denied.loaded, { chunks: 1, writes: 0 });
  writeFileSync(join(second, home), ROUTE.replace('"rack"', '"cart"'));
  const changed = run(['read', build.task, '--item', start, '--source', 'second', '--path', home, '--lines', FULL], undefined, 4);
  assert.equal(changed.response.result, 'stale_input');
  assert.deepEqual(changed.loaded, { chunks: 1, writes: 0 });
});

test('managed reads use the current file grant before explaining another partition', async () => {
  const workspace = join(sandbox, 'managed-workspace');
  const local = join(sandbox, 'managed-local');
  mkdirSync(local);
  writeFileSync(join(local, 'queue.mjs'), 'export function wait() { return "queued"; }\n');
  buildWorkspace(workspace);
  const { assembleManagedWorkspace } = await kit('api/managed-workspace.mjs');
  const pin = { revision: 'fixed-1', scope: 'reader-1' };
  const member = { path: 'routing.mjs', locator: 'routing', sha256: createHash('sha256').update(ROUTE).digest('hex'),
    bytes: Buffer.byteLength(ROUTE) };
  let allowed = true;
  const provider = {
    sourceV: 1, version: 'managed-scoped-fixture',
    open: () => ({ status: 'ok', pin }),
    list: () => ({ status: 'ok', pin, members: [member] }),
    read: () => allowed ? { status: 'ok', pin, member, text: ROUTE } : { status: 'denied' },
    diff: () => assert.fail('A fixed-source read requested a diff'),
  };
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  const app = assembleManagedWorkspace(workspace, { version: 'managed-scoped-fixture', sourceProvider: provider },
    { select: inactive, recheck: inactive },
    { conventionWorkspaceV: 1, grant: () => ({ actor: 'fixture', scope: 'read' }) });
  assert.equal((await app.run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources: [
    { id: 'local', kind: 'directory', root: local }, { id: 'remote', kind: 'managed' },
  ] }))).result, 'applied');
  const build = await app.run(['build', '--source', 'local', '--source', 'remote', '--goal-file', '-'], 'Check the scheduled handoff');
  const from = build.items.find(item => item.rows.includes(build.inventory.find(row =>
    row.source === 'local' && row.kind === 'exit').id)).item;
  const args = ['read', build.task, '--item', from, '--source', 'remote', '--path', member.path, '--lines', FULL];
  allowed = false;
  await assert.rejects(app.run(args), { result: 'out_of_scope' });
  allowed = true;
  const visited = await app.run(args);
  assert.equal(visited.version, pin.revision);
  assert.ok(visited.current.exits.total >= 2);
  allowed = false;
  await assert.rejects(app.run(['read', build.task, '--item', from, '--evidence', visited.evidence]), { result: 'out_of_scope' });
});
