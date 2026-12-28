import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { author } from './fixtures/v32/workspace.mjs';

const staging = mkdtempSync(join(tmpdir(), 'kb-v36-runtime-'));
after(() => rmSync(staging, { recursive: true, force: true }));
const kit = (fixture, name) => import(pathToFileURL(join(fixture.w, 'kit', name + '.mjs')).href);
let archive;
function fixtureOf(name) { return createTrial(join(staging, name), archive ??= packageWorkspace(staging)); }

function actionItem(run, task, summary) {
  for (const action of summary.next ?? []) {
    if (action.kind !== 'agent') continue;
    for (const id of action.items) {
      const location = action.locate?.find(row => row.id === id);
      const item = location ? Object.fromEntries(run(['try-read', task, '--check', '--section', location.section,
        '--cursor', location.cursor, '--request-file', '-'], { at: summary.at }).review.records.map(row => [row.key, row.value])) :
        summary.items?.find(row => row.id === id);
      assert.equal(item?.id, id);
      if (item.probe) return item;
    }
  }
}

test('following a verified return shows a new same-direction result before the old comparison', async () => {
  const fixture = fixtureOf('next-effect');
  const { assemble } = await kit(fixture, 'api/workspace');
  writeFileSync(join(fixture.publicRoot, 'entry.mjs'), [
    "import { authorizeLoad } from './policy.mjs';",
    'export function enter(load) {',
    '  if (authorizeLoad(load)) { load.open = true; }',
    '}', '',
  ].join('\n'));
  writeFileSync(join(fixture.publicRoot, 'policy.mjs'), [
    "import { inspectLoad } from './inspection.mjs';",
    'export function authorizeLoad(load) {',
    '  return inspectLoad(load);',
    '}', '',
  ].join('\n'));
  const condition = 'load.ready && !load.blocked';
  writeFileSync(join(fixture.publicRoot, 'inspection.mjs'), `export function inspectLoad(load) {\n  return ${condition};\n}\n`);
  const sdk = assemble(fixture.w, { version: 'v36-next-effect' });
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: 'site', kind: 'directory', root: fixture.publicRoot }],
  });
  const { task, next: { item } } = run(['build', '--source', 'site', '--goal-file', '-'], '核对开启条件');
  const read = (path, lines) => run(['read', task, '--item', item, '--source', 'site', '--path', path, '--lines', lines]);
  const focus = evidence => run(['try-read', task, '--check', '--evidence', evidence]).useCheck;
  const first = focus(read('entry.mjs', '2-3').evidence);
  const fromEntry = actionItem(run, task, first);
  assert.equal(fromEntry?.probe.direction, 'effect');
  assert.equal(fromEntry.probe.sites[0].path, 'entry.mjs');
  const targetIndex = fromEntry.after.excerpts.findIndex(row => row.original.includes('return inspectLoad(load)'));
  const target = fromEntry.probe.sites[targetIndex];
  assert.equal(target?.path, 'policy.mjs');
  const fromPolicy = actionItem(run, task, focus(read(target.path, target.lines).evidence));
  assert.equal(fromPolicy?.probe.direction, 'effect');
  assert.equal(fromPolicy.probe.sites[0].path, target.path);
  assert.ok(fromPolicy.probe.sites.some(site => site.path === 'inspection.mjs'), JSON.stringify(fromPolicy.probe));
  assert.ok(fromPolicy.after.excerpts.some(row => row.original.includes(condition)));
  assert.notEqual(fromPolicy.id, fromEntry.id);
  assert.deepEqual(actionItem(run, task, first), fromEntry);
});

test('explicit evidence changes the verified starting point and identical calls preserve the result', async () => {
  const fixture = fixtureOf('priority');
  const { assemble } = await kit(fixture, 'api/workspace');
  const { storedEvidence } = await kit(fixture, 'knowledge/merge');
  const save = (path, entry, guard, field, flag) => writeFileSync(join(fixture.publicRoot, path), [
    'function ' + entry + '(request, desk) {',
    '  if (' + guard + '(request)) { desk.' + field + " = 'open'; }",
    '}',
    'function ' + guard + '(request) {',
    '  return !!request.' + flag + ';',
    '}', '',
  ].join('\n'));
  save('queue.mjs', 'submit', 'isAllowed', 'ready', 'attended');
  save('lamp.mjs', 'light', 'isSunset', 'glow', 'dark');
  writeFileSync(join(fixture.publicRoot, 'notes.txt'), Array.from({ length: 12 }, (_, i) => '检修清单第' + (i + 1) + '行。').join('\n') + '\n');
  const sdk = assemble(fixture.w, { version: 'v36-runtime-test' });
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: 'site', kind: 'directory', root: fixture.publicRoot }],
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'station', period: 'current' } },
  });
  const started = run(['build', '--source', 'site', '--goal-file', '-'], '检查处理过程');
  const { task, next: { item } } = started;
  const read = (path, lines = '1-3') => run(['read', task, '--item', item, '--source', 'site', '--path', path, '--lines', lines]);
  const logged = Array.from({ length: 12 }, (_, i) => read('notes.txt', `${i + 1}-${i + 1}`));
  const queued = read('queue.mjs');
  assert.ok(queued.evidence);
  assert.ok(queued.useCheck.next.some(action => action.kind === 'agent' &&
    action.reason.includes(`try-read ${task} --check --evidence ${queued.evidence} --json`)));
  const check = ['try-read', task, '--check'];
  let current;
  let older;
  let lamp;
  for (const [path, expression, requestId] of [[queued.path, 'request.attended', 'queue'], ['lamp.mjs', 'request.dark', 'lamp']]) {
    const original = path === queued.path ? queued : (lamp = read(path));
    assert.ok(original.evidence);
    const body = { at: started.useCheck.at, requestId, sources: [original.evidence] };
    const focused = run([...check, '--request-file', '-'], body).useCheck;
    const action = actionItem(run, task, focused);
    assert.equal(action?.probe.sites[0].path, original.path);
    assert.ok(action.after?.excerpts?.some(row => row.original.includes(expression)));
    assert.deepEqual(run([...check, '--request-file', '-'], body).useCheck, focused);
    if (!older) older = { body, focused };
    current = focused;
    for (const row of original.useCheck.items) for (const site of row.probe?.sites ?? []) {
      assert.equal(site.path, original.path);
      assert.ok(Number(site.lines.split('-').at(-1)) <= 3);
    }
  }
  assert.ok(older.focused.nextCursor);
  assert.deepEqual(run([...check, '--request-file', '-'], older.body).useCheck, older.focused);
  assert.ok(current.nextCursor);
  const cursors = new Set();
  while (current.nextCursor) {
    assert.ok(!cursors.has(current.nextCursor));
    cursors.add(current.nextCursor);
    current = run(check).useCheck;
  }
  const refs = new Set();
  let cursor;
  do {
    const { review } = run([...check, '--section', '/items', '--page-size', '5', '--request-file', '-',
      ...(cursor ? ['--cursor', cursor] : [])], { at: current.at });
    for (const { value } of review.records) if (!value.probe) for (const ref of value.refs) refs.add(ref);
    cursor = review.nextCursor;
  } while (cursor);
  for (const row of logged) assert.ok(refs.has(storedEvidence({ id: row.evidence, ...row.verified }).id));
  assert.deepEqual(run(check).useCheck, current);

  const short = [...check, '--evidence', queued.evidence];
  const selected = run(short).useCheck;
  const restored = actionItem(run, task, selected);
  assert.equal(restored?.probe.sites[0].path, queued.path);
  assert.ok(restored.after?.excerpts?.some(row => row.original.includes('request.attended')));
  assert.deepEqual(run(short).useCheck, selected);
  const targetIndex = restored.after.excerpts.findIndex(row => row.original.includes('request.attended'));
  const target = restored.probe.sites[targetIndex];
  const targetRead = read(target.path, target.lines);
  const shifted = actionItem(run, task, run([...check, '--evidence', targetRead.evidence]).useCheck);
  assert.equal(shifted?.id, restored.id);
  assert.deepEqual(shifted.probe.sites[0], target);
  assert.deepEqual(shifted.after.excerpts[0], restored.after.excerpts[targetIndex]);
  assert.deepEqual(shifted.probe.sites[1], restored.probe.sites[0]);
  const back = actionItem(run, task, run(short).useCheck);
  assert.equal(back?.id, restored.id);
  assert.deepEqual(back.probe.sites, restored.probe.sites);
  assert.deepEqual(actionItem(run, task, selected), restored, 'old detail still uses its original position order');
  const previousSuggestion = process.env.KB_USE_CHECK_SUGGESTIONS;
  try {
    process.env.KB_USE_CHECK_SUGGESTIONS = '0';
    const quiet = read('queue.mjs');
    assert.equal(quiet.evidence, queued.evidence);
    assert.ok(!JSON.stringify(quiet.useCheck).includes('--check --evidence'));
  } finally {
    if (previousSuggestion === undefined) delete process.env.KB_USE_CHECK_SUGGESTIONS;
    else process.env.KB_USE_CHECK_SUGGESTIONS = previousSuggestion;
  }
  const editor = author(run, task);
  const written = editor.write(editor.form('save', [
    ['status', 'object', { item, name: '工作台状态', type: 'Capability', anchor: 'isSunset', basis: lamp.evidence }],
    ['display', 'claim', { item, target: '@status', kind: 'observation', text: '灯点亮后工作台显示就绪。', basis: lamp.evidence }],
  ]));
  assert.equal(written.useCheck?.subject, 'candidate', JSON.stringify(written).slice(0, 2000));
  assert.equal(actionItem(run, task, written.useCheck)?.probe.sites[0].path, lamp.path);
});

test('managed scoped reads omit the ordinary shortcut and withdrawn grants block focused check details', async () => {
  const fixture = fixtureOf('managed');
  const { assembleManagedWorkspace } = await kit(fixture, 'api/managed-workspace');
  const raw = () => ({ status: 'raw', reason: 'inactive' });
  let original = true;
  const sdk = assembleManagedWorkspace(fixture.w, { version: 'v36-runtime-managed' }, { select: raw, recheck: raw }, {
    conventionWorkspaceV: 1,
    grant: (_pin, kind) => kind === 'investigate' && !original ? undefined : { actor: 'author', scope: 'test-scope' },
  });
  const run = (args, input = '') => sdk.run(args, typeof input === 'string' ? input : JSON.stringify(input));
  writeFileSync(join(fixture.publicRoot, 'inventory.mjs'), 'function enter(record) {\n  if (record.approved) { record.active = true; }\n}\n');
  await run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: 'site', kind: 'directory', root: fixture.publicRoot }],
  });
  const built = await run(['build', '--source', 'site', '--goal-file', '-'], '核对登记流程');
  const task = built.task;
  const read = await run(['read', task, '--item', built.next.item, '--source', 'site', '--path', 'inventory.mjs', '--lines', '1-2']);
  assert.ok(read.evidence);
  assert.ok(!JSON.stringify(read.useCheck).includes('--check --evidence'));
  for (const item of read.useCheck.items) for (const site of item.probe?.sites ?? []) {
    assert.equal(site.path, 'inventory.mjs');
    assert.ok(Number(site.lines.split('-').at(-1)) <= 2);
  }
  const check = ['try-read', task, '--check'];
  await assert.rejects(run([...check, '--evidence', read.evidence]));
  const request = { at: built.useCheck.at, requestId: 'focus', sources: [read.evidence] };
  const result = await run([...check, '--request-file', '-'], request);
  assert.ok(result.useCheck?.at);
  original = false;
  await assert.rejects(run([...check, '--request-file', '-'], request), { result: 'stale_input' });
  await assert.rejects(run([...check, '--section', '/items', '--request-file', '-'], { at: result.useCheck.at }),
    { result: 'stale_input' });
});

test('scoped evidence admits a joined probe only after both consecutive lines are authorized', async () => {
  const fixture = fixtureOf('scoped-join');
  const { assembleManagedWorkspace } = await kit(fixture, 'api/managed-workspace');
  const { authorCheckFrame } = await kit(fixture, 'api/use-check-frame');
  const { checkSourceWindow } = await kit(fixture, 'api/use-check-sources');
  const { productionRuntime } = await kit(fixture, 'api/production-runtime');
  const raw = () => ({ status: 'raw', reason: 'inactive' });
  const ports = { version: 'v36-joined-scope' };
  const sdk = assembleManagedWorkspace(fixture.w, ports, { select: raw, recheck: raw }, {
    conventionWorkspaceV: 1, grant: () => ({ actor: 'author', scope: 'section' }),
  });
  const run = (args, input = '') => sdk.run(args, typeof input === 'string' ? input : JSON.stringify(input));
  const path = 'operation.opaque';
  const rows = ['catalog', "  object.zone = 'east';", '  object.enabled = true;', 'result'];
  writeFileSync(join(fixture.publicRoot, path), rows.join('\n') + '\n');
  await run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: 'site', kind: 'directory', root: fixture.publicRoot }],
  });
  const { task, next: { item } } = await run(['build', '--source', 'site', '--goal-file', '-'], '核对物品登记');
  const read = lines => run(['read', task, '--item', item, '--source', 'site', '--path', path, '--lines', lines]);
  const first = await read('2-2');
  assert.ok(first.evidence);
  const { digest: _digest, ...position } = first.current.at;
  const inspect = lines => {
    const frame = authorCheckFrame(fixture.w, productionRuntime(fixture.w, ports), task,
      { scope: 'root-only', original: true, managed: true, items: [item] });
    return checkSourceWindow(frame, [], [], [], null, undefined, [{ id: 'paired-read', probe: { direction: 'alternative',
      reason: '并读写入', distinction: '查看连续写入', sites: [{ ...position, lines, role: '同组写入' }], limitations: [] } }]).items;
  };
  assert.ok(!JSON.stringify(inspect('2-3')).includes(rows[2]));
  assert.ok((await read('4-4')).evidence);
  assert.ok(!inspect('2-4').some(row => row.probe?.direction));
  assert.ok((await read('3-3')).evidence);
  const joined = inspect('2-3').find(row => row.probe?.direction === 'alternative');
  assert.equal(joined?.position.lines, '2-3');
  assert.deepEqual(joined.after.excerpts.map(row => row.original), [rows.slice(1, 3).join('\n')]);
  assert.ok(!inspect('1-3').some(row => row.probe?.direction), 'coverage must not extend one line beyond the grant');
});

test('a whole-file request can select its real implementation after eight unrelated narrow reads', async () => {
  const fixture = fixtureOf('whole-file');
  const { assemble } = await kit(fixture, 'api/workspace');
  const sdk = assemble(fixture.w, { version: 'v36-whole-focus' });
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  const content = "import { qualify } from './selection.mjs';\nexport function enter(load) {\n" +
    '  const grade = qualify(load);\n  if (!grade) return null;\n  load.grade = grade;\n  return load;\n}\n';
  writeFileSync(join(fixture.publicRoot, 'admission.mjs'), content);
  writeFileSync(join(fixture.publicRoot, 'selection.mjs'), 'export function qualify(load) {\n  return load.screened && !load.recalled;\n}\n');
  writeFileSync(join(fixture.publicRoot, 'clutter.mjs'), Array.from({ length: 8 }, (_, index) => [
    `function mark${index}(display) {`, `  if (ready${index}(display)) { display.slot${index} = true; }`, '}',
    `function ready${index}(display) { return !!display.active; }`,
  ].join('\n')).join('\n') + '\n');
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: 'site', kind: 'directory', root: fixture.publicRoot }],
  });
  const { task, next: { item } } = run(['build', '--source', 'site', '--goal-file', '-'], '核对处理行为');
  const read = (path, lines) => run(['read', task, '--item', item, '--source', 'site', '--path', path,
    ...(lines ? ['--lines', lines] : [])]);
  const whole = read('admission.mjs');
  assert.equal(whole.verified.lines, undefined);
  assert.ok(whole.evidence);
  for (let offset = 1; offset <= 32; offset += 4) assert.ok(read('clutter.mjs', `${offset}-${offset + 2}`).evidence);
  const chosen = run(['try-read', task, '--check', '--evidence', whole.evidence]).useCheck;
  const probe = actionItem(run, task, chosen);
  assert.equal(probe?.probe.sites[0].path, whole.path);
  assert.ok(probe.probe.sites.some(site => site.path === 'selection.mjs'));
  assert.ok(probe.after.excerpts.some(row => row.original.includes('load.screened && !load.recalled')));
});
