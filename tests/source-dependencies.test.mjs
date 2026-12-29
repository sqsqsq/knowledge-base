import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const file = 'dispatch.mjs';
const original = [
  'export function dispatch(job, queue) {',
  "  if (!job.valid) return 'invalid';",
  "  if (job.closed) return 'closed';",
  "  if (!job.owner) return 'unassigned';",
  "  if (job.dryRun) return 'preview';",
  "  if (!job.approved) return 'waiting';",
  '  queue.send(job.owner, job.id);',
  "  return 'sent';",
  '}',
  '',
].join('\n');

test('an exit read retains each known entry condition and its direction outside the requested excerpt', () => {
  const f = open({ [file]: original,
    'inline.mjs': "export function send(job) { if (!job.valid) return 'invalid'; if (job.closed) return 'closed'; return 'sent'; }\n",
  }, 'Explain when a job is sent');
  const read = f.run(['read', f.task, '--item', f.item, '--source', 'notes', '--path', file, '--lines', '8-8']);
  assert.equal(read.content, "  return 'sent';");
  const exit = read.current.exits.records.find(row => row.resolvedReturn === 'sent');
  assert.ok(exit, JSON.stringify(read.current));
  assert.deepEqual(exit.dependencies.conditions.map(({ lines, holds }) => [lines, holds]),
    [['2-2', false], ['3-3', false], ['4-4', false], ['5-5', false], ['6-6', false]]);
  const oneLine = f.run(['read', f.task, '--item', f.item, '--source', 'notes', '--path', 'inline.mjs', '--lines', '1-1']);
  const sameLine = oneLine.current.exits.records.find(row => row.resolvedReturn === 'sent').dependencies.conditions;
  assert.deepEqual(sameLine.map(({ lines, holds }) => [lines, holds]), [['1-1', false], ['1-1', false]]);
  assert.ok(sameLine[0].column < sameLine[1].column);
});

test('scoped source-key lookup reaches the 1000th and 1001st same-name member and resumes in order', async () => {
  const f = open({ 'entry.mjs': 'export function entry() { return 0; }' }, 'Find a policy', {
    more: { other: { 'a.mjs': 'export function other() { return 0; }' },
      target: { 'a.mjs': 'export function a() { return 1; }', 'b.mjs': 'export function b() { return 2; }' } },
  });
  const { productionRuntime } = await f.load('api/production-runtime');
  const { parseSaved } = await f.load('app/configuration');
  const runtime = productionRuntime(f.workspace);
  const scan = runtime.production.state.scan(parseSaved(runtime.load()).workspace, f.task);
  const sources = scan.readySummary().task.sources.map(row => row.id);
  const other = sources.indexOf('other'), target = sources.indexOf('target');
  assert.ok(other < target, String(sources));

  // Use the same SQL and pinned manifest as the workspace. The high fan-out rows
  // here test lookup, so no separate syntax parse is needed for each identical name.
  const db = new DatabaseSync(join(f.workspace, '.kb', 'tasks.sqlite'));
  const add = db.prepare('INSERT INTO scan_members (task, source, ordinal, path, data) VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 2; i <= 1000; i++) add.run(f.task, other, i, 'decoy-' + i, '{}');
  db.exec('COMMIT');
  db.close();
  const key = 'policy';
  const indexed = (source, member) => ({ source, member, keys: new Map([[key, [1]]]) });
  scan.saveKeys({ source: 0, cursor: 0 }, { source: sources.length, cursor: 0 },
    [...Array.from({ length: 999 }, (_, i) => indexed(other, i + 1)), indexed(target, 1)]);
  const firstTarget = [{ source: target, path: 'a.mjs' }];
  assert.equal(scan.findKeys([key], 1000).matches.get(key).at(-1).source, target);
  scan.rekey([indexed(other, 1000)]);
  assert.ok(scan.findKeys([key], 1000).matches.get(key).every(row => row.source === other));
  assert.deepEqual(scan.findKeys([key], 1, firstTarget).matches.get(key), [{ source: target, path: 'a.mjs', lines: [1] }]);

  scan.rekey([indexed(target, 2)]);
  const scope = [...firstTarget, { source: target, path: 'b.mjs' }];
  const first = scan.findKeys([key], 1, scope.toReversed());
  assert.deepEqual(first.matches.get(key).map(row => row.path), ['a.mjs']);
  assert.ok(first.next.get(key));
  const second = scan.findKeys([key], 1, scope, first.next);
  assert.deepEqual(second.matches.get(key).map(row => row.path), ['b.mjs']);
  assert.equal(second.next.size, 0);

  const fixed = scan.readySummary().task.sources;
  const { indexChangedSourceKeys } = await f.load('app/production/use-check-counterparts');
  const measured = [];
  const result = indexChangedSourceKeys({ readBatch(source, members) {
    const result = runtime.production.sources.readBatch(source, members);
    for (const [path, content] of result.contents) measured.push({ source: source.id, path, bytes: content.length });
    return result;
  } }, scan, fixed, new Set(['target/b.mjs']));
  assert.deepEqual(result, { scope: [{ source: target, path: 'b.mjs' }], limited: false, cursor: undefined });
  assert.deepEqual(measured, [{ source: 'target', path: 'b.mjs',
    bytes: Buffer.byteLength('export function b() { return 2; }') }]);
  const reversed = f.run(['build', '--source', 'notes', '--source', 'target', '--source', 'other', '--goal-file', '-'],
    'Find a policy with source order reversed');
  const reverseScan = runtime.production.state.scan(parseSaved(runtime.load()).workspace, reversed.task);
  const reordered = reverseScan.readySummary().task.sources.map(row => row.id);
  const earlyTarget = reordered.indexOf('target'), lateOther = reordered.indexOf('other');
  assert.ok(earlyTarget < lateOther, String(reordered));
  const copy = new DatabaseSync(join(f.workspace, '.kb', 'tasks.sqlite'));
  copy.prepare('INSERT INTO scan_members SELECT ?, ?, ordinal, path, data FROM scan_members WHERE task=? AND source=? AND ordinal>1')
    .run(reversed.task, lateOther, f.task, other);
  copy.close();
  reverseScan.saveKeys({ source: 0, cursor: 0 }, { source: reordered.length, cursor: 0 },
    [indexed(earlyTarget, 1), ...Array.from({ length: 1000 }, (_, i) => indexed(lateOther, i + 1))]);
  assert.equal(reverseScan.findKeys([key], 1000).matches.get(key)[0].source, earlyTarget);
  assert.deepEqual(reverseScan.findKeys([key], 1, [{ source: earlyTarget, path: 'a.mjs' }]).matches.get(key),
    [{ source: earlyTarget, path: 'a.mjs', lines: [1] }]);
});

test('a natural write queues cited exit dependencies for fixed-source reread and prepare', () => {
  const f = open({ [file]: original }, 'Explain when a job is sent');
  const head = { type: 'BusinessObject', name: '工单投递', anchor: 'sent', kind: 'implementation' };
  const first = f.write(head, "## 投递\n工单总会投递。\n依据 dispatch.mjs#L8-L8\n");
  assert.equal(first.body.result, 'saved', first.raw);
  const check = ['try-read', f.task, '--check', '--request-file', '-'];
  let current = first.body.useCheck;
  const seen = new Map();
  for (let page = 0; page < 6; page++) {
    assert.equal(current.sourceBasis?.section, '/sourceBasis');
    const pageOutput = f.run(['try-read', f.task, '--check', '--section', current.sourceBasis.section, '--request-file', '-'],
      { at: current.at }).review;
    for (const { value: item } of pageOutput.records) {
      const [before, after] = item.probe.sites;
      assert.equal(after.lines, '8-8');
      seen.set(before.lines, before.role);
    }
    if (!current.nextCursor) break;
    current = f.run(check, { at: current.at, cursor: current.nextCursor, requestId: 'page-' + page }).useCheck;
  }
  assert.deepEqual([2, 3, 4, 5, 6].map(line => seen.get(line + '-' + line)), Array(5).fill('进入条件为假'));

  const revised = f.write({ replace: first.body.items.find(row => row.id === '投递').ref, reason: '按出口依据补齐条件' },
    "## 投递\n工单有效、未关闭、已分派、已批准且不是试运行时才投递。\n依据 dispatch.mjs#L2-L8\n");
  assert.equal(revised.body.result, 'saved', revised.raw);
  const prepared = f.run(['prepare', f.task]);
  assert.equal(prepared.result, 'prepared', JSON.stringify(prepared));
  assert.ok(prepared.useCheck?.at);
  const reread = f.run(['read', f.task, '--item', f.item, '--source', 'notes', '--path', file, '--lines', '6-8']);
  assert.match(reread.content, /!job\.approved/);
  assert.ok(reread.current.exits.records.some(row => row.line === 8 &&
    row.dependencies.conditions.some(dep => dep.lines === '6-6' && !dep.holds)));
});

test('a saved investigation resumes past a batch of unrelated additions and finds a late exception', () => {
  const goal = '说明展品怎样交接';
  const earlier = '封存的展品退回并返回 RETURNED，否则由交接员接收并返回 OPEN。';
  const old = {
    'check.py': "def accept(item, desk):\n    if item.sealed:\n        return 'RETURNED'\n    desk.receive(item)\n    return 'OPEN'\n",
    'transfer.mjs': [
      'function transfer(parcel, display) {',
      '  const units = parcel.units;',
      '  if (units > 2) {',
      '    display.forward(units);',
      '    return true;',
      '  }',
      '  display.retain(units);',
      '  return true;',
      '}', '',
    ].join('\n'),
  };
  const f = open(old, goal, { more: { rules: { 'base.md': '# 值班\n\n每日 9 点开门。\n' } } });
  const saved = f.write({ type: 'BusinessObject', name: '展品', kind: 'implementation', source: 'notes' },
    '## 交接\n' + earlier + '\n依据 check.py#L1-L5\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  for (let i = 0; i < 8; i++) f.put('../rules/' + i + '-unrelated.md', '# 灯具\n\n走廊照明每天检查。\n');
  f.put('../rules/late.md', '# 交接附件\n\n封存的展品经复勘解除后，当日可以再次接收。\n');
  const changed = f.run(['build', '--source', 'notes', '--source', 'rules', '--previous', f.task, '--goal-file', '-'], goal);
  assert.equal(changed.reviewHint, undefined, JSON.stringify(changed.reviewHint));
  assert.ok(changed.useCheck?.nextCursor, JSON.stringify(changed.useCheck));
  f.task = changed.task;
  const original = f.run(['read', f.task, '--item', changed.next.item, '--source', 'notes', '--path', 'transfer.mjs', '--lines', '2-8']);
  const probe = original.current.probes?.find(row => row.relation);
  assert.ok(probe?.id);
  const selected = f.run(['try-read', f.task, '--check', '--evidence', original.evidence]).useCheck;
  assert.ok(selected.nextCursor, 'choosing a registered original keeps the next changed page');
  assert.ok(!JSON.stringify(selected).includes('late.md'));
  const precise = f.run(['try-read', f.task, '--check', '--evidence', original.evidence, '--probe', probe.id]).useCheck;
  assert.ok(precise.nextCursor, 'choosing an exact probe keeps the next changed page');
  assert.ok(!JSON.stringify(precise).includes('late.md'));
  const next = f.run(['try-read', f.task, '--check']);
  const details = f.run(['try-read', f.task, '--check', '--section', '/items', '--request-file', '-'],
    { at: next.useCheck.at }).review.records.map(({ value }) => value);
  const reopened = details.filter(item => item.probe?.reason === 'unread-counterpart');
  assert.deepEqual(reopened.map(item => [item.position.source, item.position.path]), [['rules', 'late.md']]);
  assert.doesNotMatch(JSON.stringify(next.useCheck), /unrelated\.md/);
  const actual = f.run(['read', f.task, '--item', changed.next.item, '--source', 'rules', '--path', 'late.md', '--lines', '3-3']);
  assert.match(actual.content, /经复勘解除后/);
  const amended = f.write({ type: 'BusinessObject', name: '展品', kind: 'document', source: 'rules' },
    '## 交接例外\n展品解除封存后，当日可重新交接。\n依据 late.md#L3-L3\n');
  assert.equal(amended.body.result, 'saved', amended.raw);
  assert.equal(f.run(['prepare', f.task]).result, 'prepared');
});

test('the ordinary reverse query records a collection dependency and reopens when a member appears', async () => {
  const goal = 'Find who archives a specimen';
  const f = open({ 'specimen.mjs': 'export function preserve(key) { return key; }\n' }, goal);
  const { sourceCoverage, observedCoverageQueries, reviewCoverageImpact } = await f.load('api/source-coverage');
  const host = { sourceCoverageV: 1, authorize: () => true };
  const reverse = task => f.run(['resume', task, '--uses', 'archive']);
  const build = previous => f.run(['build', '--source', 'notes', '--previous', previous, '--goal-file', '-'], goal);
  const before = reverse(f.task);
  assert.equal(before.query.coverage, 'complete');
  assert.deepEqual(before.query.members, []);
  const [receipt] = observedCoverageQueries(sourceCoverage(f.workspace, f.task, host));
  assert.ok(receipt.replayed);
  const [dependency] = receipt.basis[0];
  assert.equal(dependency.kind, 'query');
  assert.equal(dependency.revision, receipt.fingerprint);

  f.put('neighbor.mjs', 'export function leave(key) { return key; }\n');
  const neighbor = build(f.task);
  const same = reverse(neighbor.task);
  assert.equal(same.query.fingerprint, before.query.fingerprint);

  f.put('desk.mjs', 'function archive(key) { return key; }\nexport function finish(key) { return archive(key); }\n');
  const changed = build(neighbor.task);
  const after = reverse(changed.task);
  assert.ok(after.query.members.some(row => row.path === 'desk.mjs'));
  const [current] = observedCoverageQueries(sourceCoverage(f.workspace, changed.task, host));
  assert.equal(current.basis[0][0].key, dependency.key);
  assert.notEqual(current.basis[0][0].revision, dependency.revision);
  const use = { ...receipt, reference: 'local-validation' };
  const change = { cause: 'changed', partitions: receipt.partitions, changed: [dependency] };
  const actions = await reviewCoverageImpact({
    uses: () => [use],
    replay: () => ({ state: 'visible', partitions: current.partitions, fingerprint: current.fingerprint,
      outcome: current.outcome, complete: true }),
  }, change);
  assert.equal(actions[0].action, 'recheck');
  const withdrawn = await reviewCoverageImpact({
    uses: () => [use], replay: () => undefined,
  }, { ...change, cause: 'withdrawn', changed: [{ kind: 'permission', key: 'notes', revision: 'previous' }] });
  assert.equal(withdrawn[0].action, 'limit');
});


const transferGoal = '说明展品怎样交接';
const transferText = '封存的展品退回并返回 RETURNED，否则由交接员接收并返回 OPEN。';
const transferFiles = { 'check.py': "def accept(item, desk):\n    if item.sealed:\n        return 'RETURNED'\n    desk.receive(item)\n    return 'OPEN'\n" };
const exceptions = [
  '封存的展品经复勘解除后，当日可以再次接收。',
  '展品已经转入修复室时，不得立即办理交接。',
  '展品所附清单签名缺失时，须先复验再交接。',
];

function changedTransfer(documents) {
  const f = open(transferFiles, transferGoal);
  const saved = f.write({ type: 'BusinessObject', name: '展品', kind: 'implementation' },
    '## 交接\n' + transferText + '\n依据 check.py#L1-L5\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  for (const [path, text] of Object.entries(documents)) f.put(path, text);
  const changed = f.run(['build', '--source', 'notes', '--previous', f.task, '--goal-file', '-'], transferGoal);
  f.task = changed.task;
  return { f, check: changed.useCheck };
}

function followTransfer({ f, check }, expected) {
  const found = new Set();
  for (let page = 0; page < 6; page++) {
    const details = f.run(['try-read', f.task, '--check', '--section', '/items', '--request-file', '-'],
      { at: check.at }).review;
    for (const { value: row } of details.records) if (row.probe?.reason === 'unread-counterpart') {
      found.add(row.position.path + ':' + row.position.lines);
    }
    if (!check.nextCursor) {
      assert.deepEqual([...found].sort(), expected.toSorted());
      return;
    }
    if (page === 0 && expected.length > 2) assert.ok(found.size < expected.length);
    check = f.run(['try-read', f.task, '--check']).useCheck;
  }
  assert.fail('source lookup never reached the end of its resumable range');
}

test('three exceptions can be followed without a rewrite, across documents and within one original', () => {
  followTransfer(changedTransfer(Object.fromEntries(exceptions.map((text, index) => [
    'note-' + index + '.md', '# 交接说明\n\n' + text + '\n',
  ]))), ['note-0.md:3-3', 'note-1.md:3-3', 'note-2.md:3-3']);
  followTransfer(changedTransfer({ 'all.md': '# 交接说明\n\n' + exceptions.join('\n\n') + '\n' }),
    ['all.md:3-3', 'all.md:5-5', 'all.md:7-7']);
});

test('four and eight same-name documents leave the substantive exception reachable', () => {
  for (const count of [4, 8]) {
    const docs = Object.fromEntries(Array.from({ length: count - 1 }, (_, index) =>
      ['log-' + index + '.md', '# 展品照片\n\n展品照片留在馆内纪念册。\n']));
    docs['exception.md'] = '# 交接说明\n\n' + exceptions[0] + '\n';
    followTransfer(changedTransfer(docs), ['exception.md:3-3']);
  }
});

test('unresolved control flow keeps the raw terminal and known early-return polarity', () => {
  const start = 'def dispatch(job, queue):\n    if not job.valid:\n        return "invalid"\n';
  const samples = {
    'loop.py': [start + '    for event in job.events:\n        queue.note(event)\n    return "sent"\n', '6-6', 'return'],
    'try.py': [start + '    try:\n        queue.send(job)\n        raise Error()\n    except Error:\n        queue.retry(job)\n', '6-6', 'raise'],
  };
  const f = open(Object.fromEntries(Object.entries(samples).map(([path, [body]]) => [path, body])), 'Explain dispatch');
  for (const [path, [, lines, op]] of Object.entries(samples)) {
    const read = f.run(['read', f.task, '--item', f.item, '--source', 'notes', '--path', path, '--lines', lines]);
    assert.equal(read.current.exits.total, 0);
    const [terminal] = read.current.unparsedExits.records;
    assert.equal(terminal.op, op);
    assert.deepEqual(terminal.dependencies.conditions.map(dep => [dep.lines, dep.holds]), [['2-2', false]]);
    assert.ok(terminal.dependencies.unresolved);
    assert.ok(terminal.dependencies.unresolvedLines.includes('4-4'));
  }
  const written = f.write({ type: 'BusinessObject', name: 'Job dispatch', kind: 'implementation' },
    '## 投递\n工单总会投递。\n依据 loop.py#L6-L6\n');
  assert.equal(written.body.result, 'saved', written.raw);
  const check = written.body.useCheck;
  assert.ok(check.sourceBasis?.observed);
  const details = f.run(['try-read', f.task, '--check', '--section', '/sourceBasis', '--request-file', '-'], { at: check.at }).review;
  assert.ok(details.records.some(({ value }) => value.probe.sites.some(site => site.lines === '2-2' && site.role === '进入条件为假') &&
    value.probe.sites.some(site => site.lines === '6-6' && site.role.includes('未解析'))));
});


test('a new source version reports an unfinished investigation in its predecessor', () => {
  const { f, check } = changedTransfer({ 'all.md': '# 交接说明\n\n' + exceptions.join('\n\n') + '\n' });
  assert.ok(check.nextCursor);
  f.put('calendar.md', '# 日历\n\n闭馆日另行登记。\n');
  const newer = f.run(['build', '--source', 'notes', '--previous', f.task, '--goal-file', '-'], transferGoal);
  const page = f.run(['try-read', newer.task, '--check', '--section', '/items', '--request-file', '-'],
    { at: newer.useCheck.at }).review;
  const remaining = page.records.find(({ value }) => value.id === 'previous-changed-range')?.value;
  assert.equal(remaining?.coverage, 'limited');
  assert.deepEqual(remaining.refs, []);
  assert.doesNotMatch(remaining.summary, /all\.md/);
});

test('a changed plain statement that only shares the subject leaves an exact range to review', () => {
  const { f, check } = changedTransfer({
    'amendment.md': '# 补充说明\n\n展品今后直接移交档案馆。\n',
    'calendar.md': '# 日历\n\n闭馆日另行登记。\n',
  });
  const summary = check.items.find(item => item.id === 'use-check:counterpart-range');
  assert.equal(summary?.coverage, 'limited');
  const page = f.run(['try-read', f.task, '--check', '--section', '/items', '--request-file', '-'],
    { at: check.at }).review;
  const range = page.records.find(({ value }) => value.id === 'use-check:counterpart-range').value;
  assert.deepEqual(range.after.sameNameProse, {
    total: 1, sites: [{ source: 'notes', path: 'amendment.md', lines: '3-3' }],
  });
  assert.ok(!page.records.some(({ value }) => value.probe?.reason === 'unread-counterpart'));
  const { next: { item } } = f.run(['resume', f.task]);
  const read = f.run(['read', f.task, '--item', item, '--source', 'notes', '--path', 'amendment.md', '--lines', '3-3']);
  assert.equal(read.content, '展品今后直接移交档案馆。');
});

test('a late parsed return is not a second raw terminal after discovery metadata runs out', async () => {
  const leading = Array.from({ length: 48 }, (_, i) => [
    'function helper' + i + '(value) {',
    ...Array.from({ length: 28 }, (_, n) => '  const part' + n + ' = value + ' + n + ';'),
    '  return part27;',
    '}',
  ]).flat();
  const guard = leading.length + 2;
  const line = leading.length + 3;
  const body = [...leading, 'export function handoff(job) {', "  if (!job.valid) return 'invalid';", "  return 'sent';", '}', ''].join('\n');
  const f = open({ [file]: body }, 'Explain when the job is sent');
  const read = f.run(['read', f.task, '--item', f.item, '--source', 'notes', '--path', file, '--lines', line + '-' + line]);
  const { productionRuntime } = await f.load('api/production-runtime');
  const { parseSaved } = await f.load('app/configuration');
  const runtime = productionRuntime(f.workspace);
  const scan = runtime.production.state.scan(parseSaved(runtime.load()).workspace, f.task)
    .readContext({ ...read.verified, id: read.evidence });
  const fact = scan.facts.find(row => row.op === 'return' && row.line === line);
  assert.ok(fact);
  assert.equal(fact.origin, undefined);
  assert.ok(scan.inventory.find(row => row.kind === 'exit' && row.line === line)?.origin);
  assert.equal(read.current.exits.total, 1);
  assert.deepEqual(read.current.exits.records[0].dependencies.conditions.map(dep => [dep.lines, dep.holds]),
    [[guard + '-' + guard, false]]);
  assert.equal(read.current.unparsedExits, undefined);
});
