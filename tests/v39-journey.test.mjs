import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';
import { author } from './fixtures/v32/workspace.mjs';

const display = '色样展签';
const goal = '说明色样展签何时可以挂出，及下架后要保留什么。';
const old = '柜架开放即可挂出色样展签。';
const revised = '挂出色样展签须柜架开放、色样已封存且未褪色；已封存但褪色时仍不可挂出。';
const neighbor = '色样展签下架后仍应保留原编号。';
const program = [
  'function putOnWall(piece, rack) {',
  '  if (canHang(piece) && rack.open) {',
  '    const card = makeCard(piece);',
  '    rack.label(card.code);',
  '  }',
  '}',
  '',
  'function putInDrawer(piece, drawer) {',
  '  if (!piece.missing) {',
  '    if (canStore(piece) && drawer.ready) {',
  '      const slip = makeSlip(piece);',
  '      drawer.register(slip.sequence);',
  '    }',
  '  }',
  '}',
  '',
  'function canHang(piece) {',
  '  return piece.sealed && !piece.fading;',
  '}',
  '',
  'function makeCard(piece) {',
  '  return piece.card;',
  '}',
  '',
  'function canStore(piece) {',
  '  return piece.dry && piece.marked;',
  '}',
  '',
  'function makeSlip(piece) {',
  '  return piece.storageSlip;',
  '}',
  '',
];
const condition = 'return piece.sealed && !piece.fading;';
const gate = 'if (canHang(piece) && rack.open)';
const use = 'rack.label(card.code)';
const source = 'materials';

function open(t) {
  const temp = resolve(tmpdir());
  const sandbox = mkdtempSync(join(temp, 'kb39-journey-'));
  t.after(() => {
    const local = relative(temp, resolve(sandbox));
    assert.ok(local.startsWith('kb39-journey-') && !local.includes(sep) && !isAbsolute(local));
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
  });
  const workspace = join(sandbox, 'workspace');
  const material = join(sandbox, 'materials');
  const knowledge = join(sandbox, 'knowledge');
  mkdirSync(material);
  mkdirSync(knowledge);
  buildWorkspace(workspace);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  delete env.KB_USE_CHECK_SUGGESTIONS;
  execFileSync('git', ['init', '-q', '-b', 'main', '--template='], { cwd: knowledge, env });
  writeFileSync(join(material, 'display.mjs'), program.join('\n'));
  writeFileSync(join(material, 'guide.txt'), [display, old, neighbor, ''].join('\n'));
  writeFileSync(join(material, 'care.txt'), '工具保养\n软刷归还时保留维护记号。\n');
  function run(args, input) {
    const result = spawnSync(process.execPath, [join(workspace, 'kit/cli/kb.mjs'), workspace, ...args, '--json'], {
      cwd: sandbox, env, encoding: 'utf8', timeout: 30_000,
      input: typeof input === 'string' ? input : JSON.stringify(input),
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, args.join(' ') + '\n' + result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.equal(run(['init', '--config-file', '-', '--apply'], {
    format: 1, sources: [{ id: source, root: material, kind: 'directory' }],
    knowledge: { id: 'gallery', root: knowledge, ref: 'refs/heads/main' },
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'gallery', period: 'test' } },
  }).result, 'applied');
  return run;
}

function read(run, task, item, path, lines) {
  const response = run(['read', task, '--item', item, '--source', source, '--path', path, ...(lines ? ['--lines', lines] : [])]);
  assert.equal(response.result, 'ok');
  assert.ok(response.evidence && response.digest && response.version);
  return response;
}

function lineRange(lines) {
  return lines.split('-').map(Number);
}

function overlaps(site, origin) {
  if (site.source !== origin.source || site.path !== origin.path || site.version !== origin.version || !site.lines) return false;
  const [first, last] = lineRange(site.lines);
  const [start, end] = lineRange(origin.lines);
  return first <= end && start <= last;
}

function selectedItem(run, task, summary, predicate) {
  const shown = summary.items?.find(predicate);
  if (shown) return shown;
  const locations = summary.next?.flatMap(action => action.locate ?? []) ?? [];
  for (const location of locations) {
    const detail = run(['try-read', task, '--check', '--section', location.section, '--cursor', location.cursor,
      '--request-file', '-'], { at: summary.at }).review;
    const item = Object.fromEntries(detail.records.map(row => [row.key, row.value]));
    assert.equal(item.id, location.id);
    if (predicate(item)) return item;
  }
}

function draftClaims(editor, receipt) {
  const questions = [
    '色样展签只要柜架开放，但色样已经褪色，还能挂出吗？',
    '色样展签下架后还要保留原编号吗？',
  ].map((question, index) => ({ id: 'view-' + index, question, role: '展签维护者', purpose: 'explain' }));
  const result = editor.trial({ op: 'ask', requestId: receipt, questions });
  return result.results.map(row => new Set(row.materials.flatMap(material =>
    (material.record?.claims ?? []).map(claim => claim.text))));
}

test('an author follows an offered qualifier across processes and uses its original to revise a draft', t => {
  const run = open(t);
  const built = run(['build', '--source', source, '--goal-file', '-'], goal);
  assert.equal(built.result, 'waiting_for_analysis');
  const { task, next: { item } } = built;
  const editor = author(run, task);
  const draft = read(run, task, item, 'guide.txt', '2-2');
  const unchanged = read(run, task, item, 'guide.txt', '3-3');
  assert.equal(draft.content, old);
  assert.equal(unchanged.content, neighbor);
  for (const document of [draft, unchanged]) {
    assert.ok(document.useCheck?.next?.every(action => !action.reason.includes('--probe')));
  }
  const initial = editor.write(editor.form('first-draft', [
    ['display', 'object', { item, type: 'Capability', name: display, anchor: display, basis: draft.evidence }],
    ['admission', 'claim', { item, target: '@display', kind: 'observation', text: old, basis: draft.evidence }],
    ['retention', 'claim', { item, target: '@display', kind: 'observation', text: neighbor, basis: unchanged.evidence }],
  ]));
  assert.equal(initial.result, 'saved');
  const target = initial.items.find(row => row.id === 'admission' && row.status === 'saved')?.ref;
  assert.ok(target, 'the first saved draft should identify the claim available for revision');
  const [priorException, priorNeighbor] = draftClaims(editor, 'before-correction');
  assert.ok(priorException.has(old));
  assert.ok(priorNeighbor.has(neighbor));

  const first = program.findIndex(line => line.startsWith('function putOnWall')) + 1;
  const last = program.findIndex(line => line.includes('const slip = makeSlip')) + 1;
  const wide = read(run, task, item, 'display.mjs', first + '-' + last);
  assert.match(wide.content, /rack\.label\(card\.code\)[\s\S]*const slip = makeSlip\(piece\)/);
  assert.ok(!wide.content.includes(condition));
  const local = wide.current.probes.find(({ probe }) => probe.sites.some(site => {
    if (!overlaps(site, wide)) return false;
    const [from, through] = lineRange(site.lines);
    const text = wide.content.split('\n').slice(from - first, through - first + 1).join('\n');
    return text.includes(gate) && text.includes(use);
  }));
  assert.ok(local, 'ordinary read should identify the controlled output and its use');
  const offeredItem = wide.useCheck.items.find(row => row.id === local.id);
  assert.ok(offeredItem);
  for (const fragment of [gate, 'const card = makeCard(piece);', use]) {
    assert.ok(JSON.stringify(offeredItem).includes(fragment), 'the first offered item should show the authorized original');
  }
  const offered = wide.useCheck.next.find(action => action.items.includes(local.id) && action.reason.includes('--probe'));
  assert.ok(offered, 'the local item should offer a precise continuation');
  const command = /kb\.cmd try-read ([a-f0-9-]+) --check --evidence ([a-f0-9]{64}) --probe ([a-f0-9]{64}) --json\b/.exec(offered.reason);
  assert.ok(command, 'the action should carry an executable ordinary command');
  assert.deepEqual(command.slice(1), [task, wide.evidence, local.id]);
  const auxiliary = read(run, task, item, 'care.txt', '2-2');
  assert.equal(auxiliary.content, '软刷归还时保留维护记号。');
  assert.ok(auxiliary.useCheck?.next?.every(action => !action.reason.includes('--probe')));
  const drawerStart = program.findIndex(line => line.startsWith('function putInDrawer')) + 1;
  const drawerEnd = program.findIndex(line => line.includes('drawer.register')) + 1;
  const drawer = read(run, task, item, 'display.mjs', drawerStart + '-' + drawerEnd);
  assert.ok(drawer.current.probes?.some(row => row.id !== local.id && row.probe.reason === local.probe.reason));

  const exact = run(['try-read', command[1], '--check', '--evidence', command[2], '--probe', command[3]]);
  assert.equal(exact.result, 'ok');
  assert.ok(exact.useCheck.at);
  const originalRoot = local.probe.sites[0];
  const selected = selectedItem(run, task, exact.useCheck, row => {
    const material = (row.after?.excerpts ?? []).map(excerpt => excerpt.original).join('\n');
    return row.probe?.sites.some(site => overlaps(site, originalRoot)) &&
      [condition, gate, use].every(fragment => material.includes(fragment));
  });
  assert.ok(selected, 'the answer or its advertised detail must join this operation to the actual qualifier');
  const index = selected.after.excerpts.findIndex(excerpt => excerpt.original.includes(condition));
  const endpoint = selected.probe.sites[index];
  assert.ok(endpoint?.version && endpoint.digest && endpoint.lines);
  assert.ok(!overlaps(endpoint, wide), 'the implementation was not within the first authorized excerpt');
  const original = read(run, task, item, endpoint.path, endpoint.lines);
  assert.equal(original.source, endpoint.source);
  assert.equal(original.version, endpoint.version);
  assert.equal(original.digest, endpoint.digest);
  assert.ok(original.content.includes(condition));
  assert.notEqual(original.evidence, wide.evidence);

  const review = editor.review();
  const change = editor.write(editor.form('corrected-draft', [
    ['admission', 'replace', { item, target, text: revised, basis: [wide.evidence, original.evidence] }],
  ], { at: review.writeRevision }));
  assert.equal(change.result, 'saved');
  const [afterException, afterNeighbor] = draftClaims(editor, 'after-correction');
  assert.ok(afterException.has(revised) && !afterException.has(old));
  assert.ok(afterNeighbor.has(neighbor));
  t.diagnostic('Ordinary read offered the selection. The test followed it in a fresh process, read the advertised original and saved the correction.');
});
