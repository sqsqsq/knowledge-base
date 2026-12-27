import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-survey-workspace-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(base);
const hooks = join(base, 'hooks');
mkdirSync(hooks);

function git(root, ...args) {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name) && !name.startsWith('GIT_CONFIG_')) delete env[name];
  execFileSync('git.exe', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + hooks, ...args], { cwd: root, env });
}

function setup(label, front, back, knowledge = false) {
  const root = join(base, label);
  const w = join(root, 'workspace');
  mkdirSync(w, { recursive: true });
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', w]);
  for (const [name, files] of [['front', front], ['back', back]]) {
    const path = join(root, name);
    mkdirSync(path);
    git(path, 'init', '-q', '-b', 'main', '--template=' + hooks);
    for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
    git(path, 'add', '--', '.');
    git(path, 'commit', '-qm', 'fixed inputs');
  }
  if (knowledge) {
    const target = join(root, 'shared');
    mkdirSync(target);
    git(target, 'init', '-q', '-b', 'main', '--template=' + hooks);
    git(target, 'commit', '-q', '--allow-empty', '-m', 'empty shared knowledge');
  }
  function run(args, body, expected = 0) {
    const command = [join(w, 'kb.cmd'), ...args, '--json'].map(token => '"' + token + '"').join(' ');
    const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
      cwd: root, input: body, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  }
  run(['init', '--config-file', '-', '--apply'], JSON.stringify({
    format: 1, sources: [{ id: 'service', kind: 'git', root: '../back' }, { id: 'client', kind: 'git', root: '../front' }],
    knowledge: knowledge ? { id: 'shared', root: '../shared', ref: 'refs/heads/main' } : undefined,
  }));
  return { front: join(root, 'front'), back: join(root, 'back'), w, run,
    build: previous => run(['build', '--source', 'service', '--source', 'client', ...(previous ? ['--previous', previous] : []),
      '--goal-file', '-'], 'Find where publishing is used') };
}

test('work item reverse lookup reads both pinned sources and keeps partial empty distinct', () => {
  const { run, front, build } = setup('two-sources', {
    'usage.mjs': 'export function keep(invoke, key) { return invoke("publish", {key}); }',
  }, { 'api.mjs': 'export function publish(key) { return key; }' });
  const start = build();
  const target = start.inventory.find(row => row.kind === 'exit' && row.entry === 'publish');
  const item = start.items.find(row => row.rows.includes(target.id)).item;
  const args = ['resume', start.task, '--item', item, '--uses'];
  const known = run([...args, 'publish']);
  assert.equal(known.query.members.length, 1);
  assert.equal(known.query.members[0].path, 'usage.mjs');
  assert.equal(known.query.members[0].source, 'client');
  assert.equal(known.query.members[0].target, 'invoke');
  assert.deepEqual(known.query.members.map(row => row.id), run([...args, 'invoke']).query.members.map(row => row.id));
  const serviceOnly = run(['build', '--source', 'service', '--goal-file', '-'], 'Find where publishing is used');
  const empty = run(['resume', serviceOnly.task, '--uses', 'archive']);
  assert.equal(empty.result, 'ok');
  assert.equal(empty.query.coverage, 'complete');
  assert.deepEqual(empty.query.members, []);
  assert.equal(run([...args, 'archive']).query.coverage, 'limited');

  writeFileSync(join(front, 'extra.odd'), 'WHEN ready DO archive token');
  git(front, 'add', '--', '.');
  git(front, 'commit', '-qm', 'include unknown format');
  const revised = build(start.task);
  const unknown = run(['resume', revised.task, '--item', item, '--uses', 'archive']);
  assert.equal(unknown.result, 'needs_more');
  assert.equal(unknown.query.coverage, 'limited');
  assert.deepEqual(unknown.query.members, []);
  assert.ok(unknown.query.unresolved.some(row => row.path === 'extra.odd'));
  assert.equal(revised.incremental.queries.find(query => query.uses === 'archive').changed, true);

  writeFileSync(join(front, 'usage.mjs'), 'export function keep(invoke, key) { return invoke("publish", {receiptKey: key}); }');
  git(front, 'commit', '-qam', 'change only the field passed by the other caller');
  const changed = build(revised.task);
  const changedQuery = changed.incremental.queries.find(query => query.uses === 'publish');
  assert.equal(changed.sources.find(row => row.id === 'service').version, start.sources.find(row => row.id === 'service').version);
  assert.equal(changedQuery.changed, true);
  assert.equal(changedQuery.after.length, 1);
});

test('raw-only no-code investigation reopens changes and can prepare a backed candidate', () => {
  const text = 'Desk handoff\nA visible ID is copied to the receipt.\nThe directory log records the return.';
  const { run, front, w, build } = setup('raw-no-code', { 'handoff.memo': text, 'empty.cfg': ' \r\n', 'retired.memo': 'Old desk' },
    { 'receipt.memo': 'Receipt\nReceive the desk identifier as receiptId.' }, true);
  const first = build();
  const raw = first.items.find(row => row.investigation?.path === 'handoff.memo');
  assert.equal(raw.investigation.kind, 'raw');
  assert.ok(!first.items.some(row => row.investigation?.path === 'empty.cfg'));
  const independent = run(['resume', first.task, '--item', raw.item, '--independent']);
  assert.equal(independent.inventory, undefined);
  assert.ok(independent.material.partitions.some(row => row.members.some(item => item.path === 'handoff.memo' && item.raw === 'readable')));
  const locate = (source, path, lines, find) => run(['read', first.task, '--item', raw.item,
    '--source', source, '--path', path, '--lines', lines, '--independent', ...(find ? ['--find', find] : [])]);
  const found = locate('client', 'handoff.memo', '1-2', 'visible ID');
  assert.deepEqual(found.search.hits, [{ line: 2, column: 3 }]);
  assert.equal(found.search.complete, false);
  assert.equal(found.evidence, undefined);
  const origin = locate('client', 'handoff.memo', '1-2');
  const target = locate('service', 'receipt.memo', '2-2');
  const member = source => independent.material.partitions.find(row => row.source === source);
  const point = (source, path, line) => ({ source, path, snapshot: member(source).snapshot, line, end: line, column: 1 });
  const at = point('client', 'handoff.memo', 2);
  const request = {
    workspace: first.workspace, task: first.task, item: raw.item, input: target.input, revision: target.revision,
    claims: [{ subject: 'desk-receipt', kind: 'document', scope: 'desk handoff', text: 'Copy the visible ID to the receipt.',
      evidence: [origin.evidence, target.evidence] }],
    localObservations: { observationV: 1, observations: [{
      at, fact: { kind: 'field', from: 'visible ID', to: 'receiptId', mode: 'copy' },
      premises: ['desk handoff'], basis: [{ role: 'receipt field', at: point('service', 'receipt.memo', 2) }],
    }] },
  };
  const submit = ['submit', first.task, '--item', raw.item, '--file', '-'];
  const wrong = structuredClone(request);
  wrong.localObservations.observations[0].at.path = 'retired.memo';
  assert.equal(run(submit, JSON.stringify(wrong), 3).result, 'out_of_scope');
  assert.equal(run(submit, JSON.stringify(request)).revision, 1);
  const resumed = run(['resume', first.task, '--item', raw.item]);
  assert.equal(resumed.localReading.observations[0].fact.to, 'receiptId');
  assert.deepEqual(resumed.localReading.observations[0].premises, ['desk handoff']);
  const exact = resumed.localReading.locations.find(row => row.source === 'client');
  assert.equal(exact.lines, '2-2');
  assert.notEqual(exact.id, origin.evidence);
  assert.match(run(['read', first.task, '--item', raw.item, '--evidence', exact.id]).content, /copied to the receipt/);
  const { localObservations: _, ...claim } = request;
  const phase = run(submit, JSON.stringify({ ...claim, input: resumed.next.input, revision: 1,
    claims: [{ ...claim.claims[0], evidence: [exact.id, target.evidence] }] }));
  assert.equal(phase.revision, 2);
  assert.equal(run(['review', first.task]).sourceChecks.comparison[0].state, 'only_read');
  const prepared = run(['prepare', first.task]);
  assert.equal(prepared.result, 'prepared');
  assert.equal(prepared.sourceChecks.read, 1);
  assert.match(readFileSync(join(w, prepared.patch), 'utf8'), /Copy the visible ID/);

  git(front, 'mv', 'handoff.memo', 'archived.memo');
  git(front, 'rm', '-q', 'retired.memo');
  writeFileSync(join(front, 'new.memo'), 'Replacement note');
  git(front, 'add', '--', '.');
  git(front, 'commit', '-qm', 'rename and replace raw members');
  const second = build(first.task);
  const moved = second.incremental.work.find(row => row.previous === raw.item);
  assert.equal(moved.after.investigation.path, 'archived.memo');
  assert.equal(moved.result, '重查');
  assert.ok(second.incremental.work.some(row => row.before.investigation?.path === 'retired.memo' && !row.item));
  const added = second.items.find(row => row.investigation?.path === 'new.memo');
  assert.ok(second.incremental.added.includes(added.item));

  writeFileSync(join(front, 'archived.memo'), text.replace('visible ID', 'desk code'));
  git(front, 'commit', '-qam', 'edit raw member');
  const third = build(second.task);
  assert.ok(third.incremental.work.some(row => row.item === moved.item && row.result === '重查'));
  assert.match(run(['read', first.task, '--item', raw.item, '--source', 'client', '--path', 'handoff.memo']).content, /visible ID/);
});

test('large reverse lookup has its own bounded pages for root and work item', () => {
  const total = 1600;
  const front = Object.fromEntries(Array.from({ length: 8 }, (_, f) => ['usage' + f + '.mjs',
    ['function publish(key) { return key; }', ...Array.from({ length: total / 8 }, (_, i) =>
      'export function call_' + f + '_' + i + '(key) { return publish(key); }')].join('\n')]));
  const { run, build } = setup('lookup-pages', front, { 'api.mjs': 'export function publish(key) { return key; }' });
  const { task } = build();
  const report = run(['review', task, '--summary']);
  assert.equal(report.review.mode, 'summary');
  const items = run(['review', task, '--section', '/items', '--page-size', '1']);
  const item = items.review.records[0].value.item;
  for (const scope of [[], ['--item', item]]) {
    const args = ['resume', task, ...scope, '--uses', 'publish'];
    const root = run(args);
    assert.equal(root.query.sections.find(row => row.section === '/query/members').total, total);
    assert.equal(root.inventory, undefined);
    assert.equal(root.query.coverage, 'complete');
    const sections = ['--section', '/query/members', '--page-size', '200'];
    const records = [];
    let cursor;
    do {
      const page = run([...args, ...sections, ...(cursor ? ['--cursor', cursor] : [])]);
      records.push(...page.review.records.map(record => record.value.id));
      cursor = page.review.nextCursor;
    } while (cursor);
    assert.equal(records.length, total);
    assert.equal(new Set(records).size, total);
    assert.equal(run([...args, '--section', '/query/scope']).review.records.length, 2);
  }
});
