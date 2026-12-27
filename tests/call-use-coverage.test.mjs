import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

test('uses keeps specialized calls and reports unevaluated parameter defaults', async t => {
  const root = mkdtempSync(join(tmpdir(), 'kb-use-coverage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, 'w');
  buildWorkspace(workspace);
  const ids = ['library', 'portal', 'getters', 'defaults'];
  for (const id of ids) mkdirSync(join(root, id));
  const write = (source, path, text) => writeFileSync(join(root, source, path), text);
  write('library', 'publish.mjs', 'export function publish(message = null) { return message; }\n');
  write('library', 'literal.py', 'def constant(value=0):\n    return value\n');
  write('portal', 'open.mjs', 'export function open(publish, key) { return key; }\n');
  write('getters', 'state.py', "def check(store, key):\n    return store.get(key) == 'ready'\n");
  write('getters', 'payload.mjs', [
    'export function accept(data) {',
    "  if (data.type === 'BOUND.v1') return data.get('caseId');",
    '  return null;',
    '}',
  ].join('\n'));

  const defaults = {
    'simple.mjs': 'export function simple(saved = publish()) { return saved; }\n',
    'typed.ts': 'export function typed(saved: boolean = publish()) { return saved; }\n',
    'pattern.mjs': 'export function pattern({ box: [value = publish()] }) { return value; }\n',
    'positional.py': 'def positional(value=publish(), /):\n    return value\n',
    'keyword.py': 'def keyword(*, value=publish()):\n    return value\n',
  };
  for (const [path, text] of Object.entries(defaults)) write('defaults', path, text);

  function run(args, input) {
    const call = spawnSync(process.execPath, [join(workspace, 'kit', 'cli', 'kb.mjs'), workspace, ...args, '--json'], {
      cwd: root, input, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.ifError(call.error);
    assert.equal(call.status, 0, call.stderr + call.stdout.slice(0, 2048));
    return JSON.parse(call.stdout);
  }
  run(['init', '--config-file', '-', '--apply'], JSON.stringify({
    format: 1, sources: ids.map(id => ({ id, kind: 'directory', root: '../' + id })),
  }));
  const build = (sources, previous) => run(['build', ...sources.flatMap(id => ['--source', id]),
    ...(previous ? ['--previous', previous] : []), '--goal-file', '-'], 'Find observed call sites.');
  const uses = (task, name) => run(['resume', task, '--uses', name]);

  await t.test('message sends are visible by callee and message name and reopen prior empty lookups', () => {
    const earlier = build(['library', 'portal']);
    const absent = uses(earlier.task, 'publish');
    assert.equal(absent.query.coverage, 'complete');
    assert.deepEqual(absent.query.members, []);
    write('portal', 'open.mjs', "export function open(publish, key) { return publish({ type: 'BOUND.v1', key }); }\n");
    const later = build(['library', 'portal'], earlier.task);
    const result = uses(later.task, 'publish');
    const byMessage = uses(later.task, 'BOUND.v1');
    assert.equal(result.query.members.length, 1, JSON.stringify(result.query));
    const [call] = result.query.members;
    assert.equal(call.target, 'publish');
    assert.equal(call.kind, 'message');
    assert.equal(call.way, '发送');
    assert.deepEqual(call.keys, ['key']);
    assert.deepEqual(byMessage.query.members.map(row => row.id), [call.id]);
    assert.equal(result.query.coverage, 'limited');
    const change = later.incremental.queries.find(query => query.uses === 'publish');
    assert.equal(change.changed, true);
    assert.deepEqual(change.before, []);
    assert.deepEqual(change.after, [call.id]);
  });

  await t.test('member message sends reopen a short-name empty lookup with binding still unresolved', () => {
    write('portal', 'open.mjs', 'export function open(bus, key) { return key; }\n');
    const earlier = build(['library', 'portal']);
    const absent = uses(earlier.task, 'publish');
    assert.equal(absent.query.coverage, 'complete');
    assert.deepEqual(absent.query.members, []);

    write('portal', 'open.mjs', "export function open(bus, key) { return bus.publish({ type: 'BOUND.v1', key }); }\n");
    const later = build(['library', 'portal'], earlier.task);
    const short = uses(later.task, 'publish');
    assert.equal(short.query.coverage, 'limited');
    assert.equal(short.result, 'needs_more');
    assert.deepEqual(short.query.members, []);
    assert.deepEqual(short.query.unresolved.map(row => row.path), ['open.mjs']);
    const gap = run(['resume', later.task]).inventory.find(row =>
      row.path === 'open.mjs' && row.kind === 'gap' && row.why === '调用绑定或动态目标待核');
    assert.ok(gap?.evidence.length);
    const exact = uses(later.task, 'bus.publish').query.members;
    assert.equal(exact.length, 1);
    assert.equal(exact[0].target, 'bus.publish');
    assert.equal(exact[0].kind, 'message');
    assert.deepEqual(uses(later.task, 'BOUND.v1').query.members.map(row => row.id), [exact[0].id]);
    const change = later.incremental.queries.find(query => query.uses === 'publish');
    assert.equal(change.changed, true);
    assert.equal(change.complete, false);
    assert.deepEqual(change.before, []);
    assert.deepEqual(change.after, []);
    assert.deepEqual(change.unresolved, ['portal/open.mjs']);
  });

  await t.test('state and payload getters remain visible by the called expression', () => {
    const { task } = build(['getters']);
    const state = uses(task, 'store.get');
    const payload = uses(task, 'data.get');
    assert.deepEqual([state.query.members.map(row => row.entry), payload.query.members.map(row => row.entry)],
      [['check'], ['accept']]);
    assert.equal(state.query.members[0].effect, 'read');
    assert.equal(uses(task, 'store').query.members[0].id, state.query.members[0].id);
    const message = uses(task, 'BOUND.v1').query.members[0];
    assert.equal(message.way, '接收');
    assert.deepEqual(message.keys, ['caseId']);
    assert.equal(uses(task, 'absent').query.coverage, 'complete');
  });

  await t.test('unanalysed defaults make only the affected source coverage limited', () => {
    const { task } = build(['library', 'defaults']);
    const result = uses(task, 'publish');
    assert.equal(result.result, 'needs_more', JSON.stringify(result.query));
    assert.equal(result.query.coverage, 'limited');
    assert.deepEqual(result.query.members, []);
    assert.deepEqual(result.query.unresolved.map(row => row.path).sort(), Object.keys(defaults).sort());
    const view = run(['resume', task]);
    for (const path of Object.keys(defaults)) {
      const gap = view.inventory.find(row => row.path === path && row.kind === 'gap' && row.why.includes('参数默认值'));
      assert.ok(gap?.evidence.length, path);
    }
  });
});
