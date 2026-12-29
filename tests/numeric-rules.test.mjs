import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildProduct } from '../scripts/build.mjs';

const temporary = mkdtempSync(join(tmpdir(), 'kb-numeric-'));
const directory = join(temporary, 'workspace');
after(() => rmSync(temporary, { recursive: true, force: true }));
buildProduct(directory, { edition: 'standard', role: 'workspace' });
const load = name => import(pathToFileURL(join(directory, 'kit', name + '.mjs')).href);
const { axes, conditions, exitEvidenceGap } = await load('app/production/authoring-observations');
const { evaluate, intersect } = await load('knowledge/judgment/conditions');
const { assemble } = await load('api/workspace');
const { buildIndex } = await load('adapters/index/build/build');
const { assemble: consume, installation, readerV2, installationV2 } = await load('api/access');
const { applicability } = await load('knowledge/judgment/decide');
const { grid } = await load('knowledge/reconstruction/grid');
const { loadPages } = await load('adapters/knowledge');
const { canonical, digest } = await load('shared/values');

const declaration = 'elapsed = number day [0,30] | receipt | unrounded';
const sourceOrigin = '// ' + declaration;

test('a declared, independently evidenced numeric axis produces typed conditions', () => {
  const axis = axes({ axis: [declaration] }, [sourceOrigin]);
  const predicate = conditions(['elapsed < 7 day'], axis);
  assert.deepEqual(JSON.parse(JSON.stringify(predicate)), { elapsed: { op: 'lt', value: 7, unit: 'day' } });
  assert.equal(evaluate(predicate, { elapsed: { value: 6.5, unit: 'day' } }).state, 'yes');
  assert.equal(evaluate(predicate, { elapsed: { value: 7, unit: 'day' } }).state, 'no');
  assert.equal(evaluate(predicate, { elapsed: { value: 6.5, unit: 'hour' } }).state, 'unknown');
  assert.equal(evaluate(predicate, {}).state, 'unknown');
  assert.throws(() => conditions(['elapsed < 7'], axis));
  assert.throws(() => conditions(['elapsed < 7 hour'], axis));
  assert.throws(() => conditions(['elapsed < 7.0000000000000001 day'], axis));
  assert.throws(() => axes({ axis: [declaration] }, ['7 days from receipt']));
  assert.throws(() => axes({ axis: [declaration] }, [sourceOrigin.replace('unrounded', 'rounded')]));
  const fromHandbook = conditions(['elapsed >= 7 day'], axis);
  const outcome = { returns: 'CHECK' };
  assert.equal(exitEvidenceGap(['当 elapsed >= 7 day 时，返回 CHECK。'], fromHandbook, outcome, axis), undefined);
  const mixed = ['If elapsed < 7 day, return FRESH and record HOLD.'];
  assert.equal(exitEvidenceGap(mixed, predicate, { returns: 'FRESH' }, axis), undefined);
  assert.ok(exitEvidenceGap(mixed, predicate, { returns: 'HOLD' }, axis));
  assert.ok(exitEvidenceGap(mixed, predicate, { returns: 'day' }, axis));
  assert.ok(exitEvidenceGap(['If elapsed < 7 day, return FRESH and HOLD.'], predicate, { returns: 'FRESH' }, axis));
  assert.ok(exitEvidenceGap(['当 elapsed > 7 day 时，返回 CHECK。'], fromHandbook, outcome, axis));
  assert.ok(exitEvidenceGap(['当 elapsed >= 7 day 且已确认记录时，返回 CHECK。'], fromHandbook, outcome, axis));
  assert.ok(exitEvidenceGap(['{"elapsed":{"value":7,"unit":"day"},"returns":"CHECK"}'], fromHandbook, outcome, axis));
});

test('write, review, formal Git and the standalone SQLite reader preserve the boundary from the scanned exit', async t => {
  const root = join(temporary, 'formal');
  const source = join(temporary, 'source');
  const reader = join(temporary, 'reader');
  const hooks = join(temporary, 'hooks');
  for (const folder of [root, source, reader, hooks]) mkdirSync(folder);
  const git = (...args) => execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', ...args], { cwd: root, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } }).trim();
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  git('commit', '--allow-empty', '-qm', 'empty fixture');
  const path = 'inspect.mjs';
  writeFileSync(join(source, 'handbook.md'), '# inspect\nIf elapsed < 7 day, return FRESH and record HOLD.\n');
  const work = assemble(directory, { version: 'numeric-tests' });
  assert.equal(work(['init', '--config-file', '-', '--apply'], JSON.stringify({
    format: 1, knowledge: { id: 'inspection', root, ref: 'refs/heads/main' },
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'inspection', period: 'initial' } },
    sources: [{ id: 'timer', root: source, kind: 'directory' }],
  })).result, 'applied');

  function amend(operator) {
    const lines = [sourceOrigin, '// Shelf workflow uses Inspection for inspect.',
      'export function inspect(elapsed) {',
      "  if (elapsed " + operator + " 7) return 'FRESH';",
      ...(operator === '<=' ? ["  if (elapsed < 30) return 'CHECK';", "  return 'EXPIRED';"] : ["  return 'CHECK';"]),
      '}', '',
    ];
    writeFileSync(join(source, path), lines.join('\n'));
    const task = work(['build', '--source', 'timer', '--goal-file', '-'], 'Inspect the shelf');
    assert.ok(task.items.length, JSON.stringify(task));
    const item = task.items.find(candidate => (candidate.rows ?? []).some(id => task.inventory.some(row => row.id === id &&
      row.kind === 'exit' && row.path === path)))?.item ?? task.next.item;
    const axis = work(['read', task.task, '--item', item, '--source', 'timer', '--path', path, '--lines', '1-1']);
    assert.equal(axis.result, 'ok', JSON.stringify(axis));
    const ref = work(['read', task.task, '--item', item, '--source', 'timer', '--path', path, '--lines', '2-' + (lines.length - 1)]);
    assert.equal(ref.result, 'ok', JSON.stringify(ref));
    const stamp = work(['review', task.task, '--summary']).writeRevision;
    return { task: task.task, item, stamp, proof: ref.evidence, axisProof: axis.evidence };
  }
  const first = amend('<');
  function read(job, path, lines) {
    const result = work(['read', job.task, '--item', job.item, '--source', 'timer', '--path', path, '--lines', lines]);
    assert.equal(result.result, 'ok', JSON.stringify(result));
    return result.evidence;
  }
  const handbook = read(first, 'handbook.md', '1-2');
  const narrow = read(first, path, '2-2');
  function write(job, mode, id, sections) {
    const audit = work(['review', job.task, '--summary']);
    const form = ['request: ' + id, 'at: ' + audit.writeRevision, 'mode: ' + mode, ...sections].join('\n');
    return work(['write', job.task, '--request-file', '-'], form);
  }
  function row(job, id, op, fields, proof = job.proof) {
    return ['## ' + id + ' ' + op, 'group: numeric', 'item: ' + job.item, ...fields, 'basis: ' + proof].join('\n');
  }
  const action = (job, target) => row(job, 'field', 'inventory',
    ['entry: action', 'target: ' + target, 'event: inspect', 'scope: receipt', 'axis: ' + declaration], job.axisProof);
  const state = (job, target) => row(job, 'state', 'inventory',
    ['entry: state', 'target: ' + target, 'event: inspect', 'scope: receipt', 'state: stateless', 'reason: 读取实参']);
  const when = condition => [condition].flat().map(bound => 'when: elapsed ' + bound);
  const exit = (job, id, target, condition, outcome) => row(job, id, 'inventory',
    ['entry: exit', 'target: ' + target, 'event: inspect', 'scope: receipt',
      ...when(condition), 'effect: returns = ' + outcome]);
  const rule = (job, id, condition, outcome) => row(job, id, 'rule',
    ['target: @item', 'use: @use', 'event: inspect', 'kind: observation', 'scope: receipt', 'name: Shelf decision',
      'state: stateless', 'exit: @' + id + '-exit', ...when(condition), 'effect: returns = ' + outcome,
      'stage: inspect', 'stage-basis: ' + narrow], narrow);
  const subjects = [
    row(first, 'item', 'object', ['type: Capability', 'name: Inspection', 'anchor: Inspection']),
    row(first, 'use', 'object', ['type: Scenario', 'name: Shelf workflow', 'anchor: Shelf workflow']),
    row(first, 'rel', 'link', ['target: @use', 'relation: uses', 'to: @item']),
    action(first, '@item'), state(first, '@item'),
  ];
  const pair = (job, id, condition, outcome) =>
    [exit(job, id + '-exit', '@item', condition, outcome), rule(job, id, condition, outcome)];

  const handbookExit = returned => row(first, 'handbook-return', 'inventory',
    ['entry: exit', 'target: @item', 'event: inspect', 'scope: receipt',
      ...when('< 7 day'), 'effect: returns = ' + returned], handbook);
  await t.test('a handbook exit registers only the value in the return position', () => {
    const statuses = ['FRESH', 'HOLD', 'day'].map(returned => {
      const observed = write(first, 'preview', 'handbook-' + returned, [...subjects, handbookExit(returned)]);
      return observed.items.find(row => row.id === 'handbook-return').status;
    });
    assert.deepEqual(statuses, ['preview', 'needs_evidence', 'needs_evidence']);
  });

  const reversed = write(first, 'preview', 'ambiguous-range', [
    ...subjects, exit(first, 'check', '@item', '<= 7 day', 'FRESH'),
  ]);
  assert.equal(reversed.items.find(row => row.id === 'check').status, 'needs_evidence', JSON.stringify(reversed));
  const rounded = write(first, 'preview', 'unitless', [...subjects, exit(first, 'check', '@item', '< 7', 'FRESH')]);
  assert.equal(rounded.items.find(row => row.id === 'check').status, 'unsupported', JSON.stringify(rounded));
  const preview = write(first, 'preview', 'one-side', [...subjects, ...pair(first, 'fresh', '< 7 day', 'FRESH')]);
  assert.ok(preview.items.every(row => ['preview', 'unchanged'].includes(row.status)), JSON.stringify(preview.items));
  assert.ok(preview.gaps.some(gap => gap.includes('elapsed = 7 day') && gap.includes('尚无规则')), JSON.stringify(preview.gaps));
  const handbookRule = row(first, 'handbook-rule', 'rule',
    ['target: @item', 'use: @use', 'event: inspect', 'kind: observation', 'scope: receipt', 'name: Shelf decision',
      'state: stateless', 'exit: @handbook-return', ...when('< 7 day'), 'effect: returns = FRESH',
      'stage: inspect', 'stage-basis: ' + handbook], handbook);
  const committed = write(first, 'apply', 'both-sides', [...subjects,
    ...pair(first, 'fresh', '< 7 day', 'FRESH'), ...pair(first, 'check', '>= 7 day', 'CHECK'),
    handbookExit('FRESH'), handbookRule]);
  assert.ok(committed.items.every(row => ['saved', 'unchanged'].includes(row.status)), JSON.stringify(committed.items));
  const report = work(['review', first.task]);
  const cells = report.checks.grid.answers.filter(row => row.event === 'inspect' && row.range);
  assert.deepEqual(cells.map(row => [row.range.lower, row.range.upper, row.effect.returns]), [
    [0, 0, 'FRESH'], [0, 7, 'FRESH'], [7, 7, 'CHECK'], [7, 30, 'CHECK'], [30, 30, 'CHECK'],
  ]);
  assert.ok(!report.checks.grid.holes.some(row => row.event === 'inspect'));

  const draftRule = report.changes.added.find(change => change.after.type === 'BusinessRule').after;
  const trial = work(['try-read', first.task, '--request-file', '-'], JSON.stringify({
    op: 'ask', requestId: 'threshold-trial', questions: [{ id: 'threshold', question: 'Inspection', role: '接收人', purpose: 'explain' }],
  }));
  const trialRules = work(['try-read', first.task, '--request-file', '-'], JSON.stringify({
    op: 'read', requestId: 'threshold-rules', revision: trial.revision, questionId: 'threshold',
    query: { op: 'rulesFor', controls: draftRule.controls, event: 'inspect', stage: 'inspect' },
  }));
  assert.ok(trialRules.results[0].items.some(row => row.rule.when.elapsed.op === 'lt'), JSON.stringify(trialRules));

  function adopt(job) {
    const review = work(['review', job.task]);
    assert.ok([...review.changes.added, ...review.changes.modified].some(change => change.after.type === 'BusinessRule'),
      JSON.stringify(review.changes.pending));
    const prepared = work(['prepare', job.task]);
    assert.equal(prepared.result, 'prepared', JSON.stringify(prepared));
    git('apply', '--check', join(directory, prepared.patch));
    git('apply', join(directory, prepared.patch));
    git('add', '--', '.');
    git('commit', '-qm', 'formal fixture');
    return git('rev-parse', 'HEAD');
  }
  const original = adopt(first);
  const records = loadPages({ root, commit: original }).map(row => row.record);
  const official = records.find(record => record.name === 'Shelf decision');
  assert.equal(official.conditions.elapsed.range.basis, 'receipt');
  const originalRefs = new Map(official.claims.map(row => [row.effect.returns, row]));
  assert.equal(originalRefs.get('FRESH').when.elapsed.op, 'lt');
  const domainProof = records.find(row => row.type === 'Evidence' && row.location === digest(canonical([path, '1-1'])));
  const outletProof = records.find(row => row.type === 'Evidence' && row.location === digest(canonical([path, '2-6'])));
  assert.ok(domainProof && outletProof && official.claims.every(row =>
    row.evidence.includes(domainProof.id) && row.evidence.includes(outletProof.id)), JSON.stringify(official.claims));
  const handbookProof = records.find(row => row.type === 'Evidence' && row.location === digest(canonical(['handbook.md', '1-2'])));
  assert.ok(handbookProof && originalRefs.get('FRESH').evidence.includes(handbookProof.id));
  assert.ok(!originalRefs.get('CHECK').evidence.includes(handbookProof.id));

  async function createSnapshot(rev, name) {
    const ref = 'refs/heads/main';
    assert.equal(git('rev-parse', ref), rev);
    return buildIndex({ root, ref, namespace: 'shelf', audience: 'staff', target: 'inspection',
      output: join(reader, name + '.sqlite') }, 'b'.repeat(64));
  }
  function readKit(snapshots) {
    writeFileSync(join(reader, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey: 'a'.repeat(64), targets: [{
      id: 'inspection', audience: 'staff', current: snapshots.at(-1).index.snapshot,
      principal: { tenant: 'shelf', reader: 'inspector' },
      snapshots: snapshots.map(({ index, name }) => ({ snapshot: index.snapshot, path: name + '.sqlite', knownAt: index.knownAt })),
    }] }));
    return readerV2(installationV2(reader));
  }
  function requestRead(read, snapshot, op, fields) {
    return read({ providerV: 2, target: 'inspection', requestId: 'read-range', snapshot, op, ...fields });
  }
  const atPoint = { event: 'inspect', stage: 'inspect', controls: official.controls };
  function readRules(read, snapshot) {
    const result = requestRead(read, snapshot, 'rulesFor', atPoint);
    assert.equal(result.status, 'ok', JSON.stringify(result));
    return result.items;
  }
  function applicable(rules, amount, unit = 'day') {
    const values = { event: 'inspect', stage: 'inspect', time_basis: 'receipt', use: official.applies_to[0],
      ...(amount === undefined ? {} : { elapsed: unit === null ? amount : { value: amount, unit } }) };
    return rules.map(row => ({ ...applicability(row.rule, { values }), result: row.rule.effect.returns }));
  }
  const firstIndex = await createSnapshot(original, 'first');
  const initial = readRules(readKit([{ index: firstIndex, name: 'first' }]), firstIndex.snapshot);
  assert.deepEqual([6.5, 7, 12, 30].map(value =>
    applicable(initial, value).find(row => row.state === 'hit')?.result), ['FRESH', 'CHECK', 'CHECK', 'CHECK']);
  assert.ok(applicable(initial, 6.5, 'hour').every(row => row.state === 'unknown'));
  assert.ok(applicable(initial, 6.5, null).every(row => row.state === 'unknown'));
  assert.ok(applicable(initial).every(row => row.state === 'unknown'));
  assert.ok(applicable(initial, 31).every(row => row.state === 'excluded'));
  assert.ok(initial.every(row => row.rule.kind === 'observation' && !row.rule.effective &&
    row.rule.evidence.includes(original + '/' + domainProof.id)));
  const codeRules = initial.filter(row => row.member.page === official.id);
  assert.equal(codeRules.length, 2);
  assert.ok(codeRules.every(row => row.rule.evidence.includes(original + '/' + outletProof.id)));

  const second = amend('<=');
  const renew = (id, condition, outcome) => row(second, id, 'replace', [
    'target: ' + official.id + '/' + originalRefs.get(outcome).id, 'reason: 新版边界', 'exit: @' + id + '-exit',
    ...when(condition), 'effect: returns = ' + outcome, 'stage: inspect', 'stage-basis: ' + second.proof,
  ]);
  const domain = [action(second, official.controls), state(second, official.controls)];
  const inclusive = [exit(second, 'fresh-exit', official.controls, '<= 7 day', 'FRESH'), renew('fresh', '<= 7 day', 'FRESH')];
  const collision = write(second, 'preview', 'crossed-cut', [...domain, ...inclusive]);
  assert.ok(collision.items.some(row => row.status === 'contradiction'), JSON.stringify(collision.items));
  const middle = ['> 7 day', '< 30 day'];
  const changed = [...domain, exit(second, 'check-exit', official.controls, middle, 'CHECK'),
    renew('check', middle, 'CHECK'), ...inclusive];
  const gap = write(second, 'preview', 'new-limit', changed);
  assert.ok(gap.gaps.some(note => note.includes('elapsed = 30 day') && note.includes('尚无规则')), JSON.stringify(gap));
  const upper = row(second, 'expired', 'rule', ['target: ' + official.controls, 'use: ' + official.applies_to[0],
    'event: inspect', 'kind: observation', 'scope: receipt', 'name: Shelf expiry', 'state: stateless', 'exit: @expired-exit',
    ...when('>= 30 day'), 'effect: returns = EXPIRED', 'stage: inspect', 'stage-basis: ' + second.proof]);
  const update = write(second, 'apply', 'inclusive', [...changed,
    exit(second, 'expired-exit', official.controls, '>= 30 day', 'EXPIRED'), upper]);
  assert.ok(update.items.every(row => ['saved', 'unchanged'].includes(row.status)), JSON.stringify(update.items));
  const open = work(['write', second.task, '--draft']);
  const draft = open.options.find(option => option.predicate.returns === 'FRESH');
  assert.equal(draft.denominator, 3);
  const confirm = (id, scope) => write(second, 'preview', id, [[
    '## select-range select', 'item: ' + second.item, 'target: ' + draft.ref, 'at: ' + open.at,
    ...(scope ? ['where: elapsed ' + scope] : []),
  ].join('\n')]).items[0];
  assert.equal(confirm('numeric-draft-one', '<= 7 day').status, 'unchanged');
  assert.equal(confirm('numeric-draft-narrower', '< 6 day').status, 'needs_evidence');
  assert.equal(confirm('numeric-draft-both').status, 'contradiction');
  const revised = adopt(second);
  const secondIndex = await createSnapshot(revised, 'second');
  const reading = readKit([{ index: firstIndex, name: 'first' }, { index: secondIndex, name: 'second' }]);
  const previous = readRules(reading, firstIndex.snapshot);
  const current = readRules(reading, secondIndex.snapshot);
  assert.equal(applicable(previous, 7).find(row => row.state === 'hit')?.result, 'CHECK');
  assert.equal(applicable(current, 7).find(row => row.state === 'hit')?.result, 'FRESH');
  assert.equal(applicable(current, 12).find(row => row.state === 'hit')?.result, 'CHECK');
  assert.equal(applicable(current, 30).find(row => row.state === 'hit')?.result, 'EXPIRED');
  const diff = requestRead(reading, secondIndex.snapshot, 'diff', {
    subject: official.id, left: firstIndex.snapshot, right: secondIndex.snapshot, question: 'Changed cutoff',
    inputs: { elapsed: { value: 7, unit: 'day' } },
  });
  assert.equal(diff.items[0]?.change, 'content', JSON.stringify(diff));
  const legacy = () => { throw new Error('V2 must use the independent reader'); };
  const prepare = consume(legacy, installationV2(reader));
  for (const [snapshot, expected] of [[firstIndex.snapshot, 'CHECK'], [secondIndex.snapshot, 'FRESH']]) {
    const actual = prepare({ v: 'kb.consume/2', op: 'prepare', target: 'inspection', requestId: 'threshold-impact',
      snapshot, goal: 'Shelf workflow', changes: [{ kind: '调整', item: official.controls, from: '原输入', to: '七天' }],
      scope: [], values: { elapsed: { value: 7, unit: 'day' } } });
    const checked = actual.findings.find(row => row.judgment?.use === official.applies_to[0])?.judgment;
    assert.equal(checked?.findings.find(row => row.state === 'hit')?.rule.effect.returns, expected, JSON.stringify(actual));
    assert.deepEqual(checked.values, []);
  }
  const files = git('ls-files', '--', 'kb').split(/\r?\n/u).filter(Boolean).map(path => ({
    path, sha256: digest(readFileSync(join(root, path))),
  }));
  writeFileSync(join(reader, 'kb.targets.json'), JSON.stringify({
    format: 1, targets: [{ id: 'inspection', root, snapshot: revised, files, tasks: [{ task: 'legacy-reading' }] }],
  }));
  const priorPort = consume(installation(reader));
  const legacyPlan = priorPort({ v: 'kb.consume/1', op: 'prepare', target: 'inspection', requestId: 'old-typed-input',
    task: 'legacy-reading', snapshot: revised, goal: 'Shelf workflow',
    changes: [{ kind: '调整', item: official.controls, from: '原输入', to: '七天' }],
    scope: [{ use: official.applies_to[0], owner: '接收人', reason: '实际使用', state: '包含' }],
    values: { event: 'inspect', stage: 'inspect', time_basis: 'receipt', elapsed: 7 } });
  const legacyRules = legacyPlan.findings.filter(row => row.rule?.controls === official.controls);
  assert.ok(legacyRules.length, JSON.stringify(legacyPlan));
  assert.ok(legacyRules.every(row => row.applicability === '待定' && row.missingKeys.includes('elapsed')));
});

test('coverage names entire open bands, isolates touching points and can resume within a smaller scope', () => {
  const numeric = axes({ axis: [declaration] }, [sourceOrigin]);
  const point = { subject: 'threshold', kind: 'observation', detail: { controls: 'obj', stateless: 'input only' } };
  const action = { id: 'action', kind: 'event', name: 'inspect', on: 'obj', evidence: ['anchor'] };
  const frame = { subject: 'inspect', scope: 'local', snapshot: 'fixture', verified: new Set(['anchor']) };
  const branch = (id, expressions, returns) => ({ rule: point, branch: { id, event: 'inspect',
    when: conditions(expressions, numeric), effect: { returns }, evidence: ['anchor'] } });
  const older = branch('early', ['elapsed < 7 day'], 'fresh');
  const recent = branch('late', ['elapsed >= 30 day'], 'hold');
  const result = grid([{ ...action, conditions: numeric }], [older, recent], [], frame);
  assert.deepEqual(result.holes.map(({ range }) => [range.lower, range.upper]), [[7, 7], [7, 30]]);
  assert.deepEqual(result.answers.map(({ range }) => [range.lower, range.upper]), [[0, 0], [0, 7], [30, 30]]);

  const earlyInclusive = branch('inclusive', ['elapsed <= 7 day'], 'fresh');
  const lateInclusive = branch('overlap', ['elapsed >= 7 day'], 'hold');
  const conflict = grid([{ ...action, conditions: numeric }], [earlyInclusive, lateInclusive], [], frame);
  assert.deepEqual(conflict.conflicts.map(({ range }) => [range.lower, range.upper]), [[7, 7]]);
  assert.equal(intersect({ all: [older.branch.when, lateInclusive.branch.when] }).state, 'no');
  assert.equal(intersect({ all: [earlyInclusive.branch.when, lateInclusive.branch.when] }).state, 'yes');

  const middle = branch('middle', ['elapsed >= 7 day', 'elapsed < 30 day'], 'inspect');
  const full = grid([{ ...action, conditions: numeric }], [older, middle, recent], [], frame);
  assert.deepEqual(full.holes, []);
  assert.deepEqual(full.conflicts, []);
  assert.equal(evaluate(middle.branch.when, { elapsed: { value: 12, unit: 'day' } }).state, 'yes');
  assert.equal(evaluate(middle.branch.when, { elapsed: { value: 30, unit: 'day' } }).state, 'no');

  const dimensions = Object.fromEntries(Array.from({ length: 11 }, (_, index) => ['axis' + index, { named: ['A', 'B'] }]));
  const large = grid([{ ...action, conditions: { ...numeric, ...dimensions } }], [older, middle, recent], [], frame);
  assert.equal(large.answers.length, 0);
  assert.equal(large.limits.length, 1);
  assert.equal(large.limits[0].numeric, true);
  const narrowed = grid([{ ...action, conditions: { ...numeric, ...dimensions, axis0: { named: ['A'] },
    axis1: { named: ['A'] } } }], [older, middle, recent], [], frame);
  assert.equal(narrowed.answers.length, 2560);
  assert.deepEqual(narrowed.limits, []);
});
