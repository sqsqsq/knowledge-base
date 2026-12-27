import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-production-ports-'));
after(() => rmSync(base, { recursive: true, force: true }));
const archive = packageWorkspace(join(base, '制品'));
const caller = join(base, '调用');
const physical = join(base, '本地 资料');
mkdirSync(caller);
mkdirSync(physical);
writeFileSync(join(physical, 'included.md'), '# 本地手册\n\n现行条款 1　仅列许可材料。\n');
writeFileSync(join(physical, 'excluded.md'), '不可查看的材料');

function installation(name) {
  const root = join(base, name);
  mkdirSync(root);
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', root]);
  const launcher = join(root, 'synthetic.mjs');
  writeFileSync(launcher, [
    "import { readFileSync } from 'node:fs';",
    "import { assemble } from './kit/api/workspace.mjs';",
    "import { boundSource, framework } from " + JSON.stringify(new URL('./fixtures/production-source.mjs', import.meta.url).href) + ";",
    "const { root, args, input, profile } = JSON.parse(readFileSync(0, 'utf8'));",
    "const calls = [];",
    "const run = assemble(root, { version: 'museum-installation', ...(profile.unbound ? {} : { sourceProvider: boundSource(profile, calls) }), ...framework(profile, calls) });",
    "try { console.log(JSON.stringify({ result: run(args, input), calls })); }",
    "catch (error) { console.log(JSON.stringify({ error: error.result ?? 'unavailable', calls })); }",
  ].join('\n'));
  const call = (args, input, profile = {}, code = 0) => {
    const result = spawnSync(process.execPath, [launcher], { cwd: caller, encoding: 'utf8', timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024, input: JSON.stringify({ root, args, input, profile }) });
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stderr + result.stdout);
    return code ? undefined : JSON.parse(result.stdout);
  };
  return Object.assign(call, { root });
}

const config = { format: 1, sources: [{ id: 'catalog', kind: 'managed' }] };
const command = ['build', '--source', 'catalog', '--goal-file', '-'];
const goal = '领取展品的处理范围';

test('managed local observations supplement private program and compare with independent pinned reading', () => {
  const call = installation('局部观察');
  const profile = { local: true };
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config), profile).result.result, 'applied');
  const task = call(command, goal, profile).result;
  assert.deepEqual(task.inventory.filter(row => row.kind === 'exit' && row.path === 'feed.flow').map(row => row.returns),
    ['WAIT', 'READY']);
  assert.ok(task.inventory.some(row => row.kind === 'use' && row.uses === 'dispatch'));
  assert.equal(task.localObservations[0].fact.kind, 'registration');
  assert.equal(task.localObservations[0].by, 'managed');
  const item = task.items.find(row => row.investigation?.kind === 'observation').item;
  const independent = call(['resume', task.task, '--item', item, '--independent'], '', profile).result;
  assert.equal(independent.localObservations, undefined);
  const path = ['read', task.task, '--item', item, '--source', 'catalog', '--path', 'feed.flow', '--lines', '1-1', '--independent'];
  const original = call(path, '', { ...profile, current: 'updated' }).result;
  assert.equal(original.content, 'route pack');
  const { at, fact } = task.localObservations[0];
  const body = { workspace: task.workspace, task: task.task, item, input: original.input, revision: original.revision,
    localObservations: { observationV: 1, observations: [{ at, fact }] } };
  const submit = ['submit', task.task, '--item', item, '--file', '-'];
  const stale = structuredClone(body);
  stale.localObservations.observations[0].at.snapshot = 'updated';
  assert.equal(call(submit, JSON.stringify(stale), profile).error, 'stale_input');
  const saved = call(submit, JSON.stringify(body), profile).result;
  assert.equal(saved.revision, 1);
  const report = call(['review', task.task], '', profile).result;
  assert.equal(report.sourceChecks.comparison[0].state, 'matched');
  assert.equal(report.sourceChecks.reading.observations[0].by, 'read');
  assert.equal(call(['resume', task.task, '--item', item, '--uses', 'dispatch'], '', { ...profile, deniedPath: 'feed.flow' })
    .error, 'out_of_scope');
});

test('stored review pages reject narrowed managed scope and stale fixed members', () => {
  const call = installation('受管分段读权');
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config)).result.result, 'applied');
  const task = call(command, goal).result;
  for (const section of ['/facts', '/locations', '/ranges']) {
    const args = ['review', task.task, '--section', section, '--page-size', '1'];
    const first = call(args, '', { current: 'updated' }).result.review;
    assert.ok(first.nextCursor);
    const resume = [...args, '--cursor', first.nextCursor];
    assert.equal(call(resume, '', { current: 'updated' }).result.review.records[0].key, '1');
    for (const profile of [{ scope: 'narrowed' }, { unlistedPath: 'feed.flow' }, { deniedPath: 'feed.flow' }]) {
      assert.equal(call(args, '', profile).error, 'out_of_scope');
      assert.equal(call(resume, '', profile).error, 'out_of_scope');
    }
    assert.equal(call(resume, '', { changedPath: 'feed.flow' }).error, 'stale_input');
  }
});

test('managed member withdrawal blocks task output and expanded queries, with healthy items still readable', () => {
  const call = installation('受管成员失权');
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config)).result.result, 'applied');
  const task = call(command, goal, { example: 'linked' }).result;
  const target = task.inventory.find(row => row.path === 'feed.flow' && row.kind === 'entry');
  assert.ok(task.inventory.some(row => row.path === 'caller.js' && row.matches?.includes(target.id)));
  function itemAt(path) {
    const row = task.inventory.find(row => row.path === path && row.kind === 'exit');
    return task.items.find(item => item.rows.includes(row.id)).item;
  }
  const healthy = itemAt('note.md');
  const linked = itemAt('caller.js');
  const profile = { example: 'linked', deniedPath: 'feed.flow' };
  assert.ok(call(['resume', task.task, '--uses', 'dispatch'], '', { example: 'linked' }).result.query.members.length);
  for (const args of [
    ['review', task.task], ['review', task.task, '--section', '/inventory'],
    ['review', task.task, '--section', '/items'], ['status', task.task], ['resume', task.task, '--item', linked],
    ['resume', task.task, '--uses', 'dispatch'], ['resume', task.task, '--uses', 'dispatch', '--item', healthy],
    ['resume', task.task, '--independent', '--item', healthy],
  ]) assert.equal(call(args, '', profile).error, 'out_of_scope', args.join(' '));
  const receipt = call(['resume', task.task, '--item', healthy], '', profile);
  assert.equal(receipt.error, undefined);
  assert.ok(receipt.result.inventory.some(row => row.path === 'note.md'));
  assert.ok(!JSON.stringify(receipt.result).includes('feed.flow'));
});

test('recorded managed member unavailability keeps healthy members usable without bypassing read verification', () => {
  const call = installation('受管成员已有缺口');
  const example = { example: 'availability' };
  const unavailable = { ...example, readFailure: { path: 'b.md', status: 'unavailable' } };
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config), unavailable).result.result, 'applied');
  const task = call(command, goal, unavailable).result;
  assert.equal(task.result, 'waiting_for_analysis');
  assert.equal(task.ranges.find(range => range.path === 'b.md').raw, 'unavailable');
  const row = task.inventory.find(entry => entry.kind === 'exit' && entry.path === 'a.js');
  const item = task.items.find(work => work.rows.includes(row.id)).item;
  for (const scope of [[], ['--item', item]]) {
    const query = call(['resume', task.task, ...scope, '--uses', 'dispatch'], '', unavailable);
    assert.equal(query.result?.result, 'needs_more', query.error);
    assert.equal(query.result.query.coverage, 'limited');
    assert.deepEqual(query.result.query.members.map(member => member.path), ['a.js']);
  }
  const independent = call(['resume', task.task, '--item', item, '--independent'], '', unavailable);
  assert.ok(independent.result.material.partitions[0].members.some(member => member.path === 'b.md' && member.raw === 'unavailable'));
  for (const section of ['/facts', '/locations', '/ranges']) {
    const page = call(['review', task.task, '--section', section], '', unavailable);
    assert.equal(page.result?.result, 'ok', page.error);
    assert.ok(page.result.review.records.some(record => record.value.path === 'a.js'));
    if (section === '/ranges') assert.ok(page.result.review.records.some(record => record.value.path === 'b.md' &&
      record.value.raw === 'unavailable'));
    else assert.ok(page.result.review.records.every(record => record.value.path !== 'b.md'));
  }
  const review = ['review', task.task, '--section', '/facts'];
  assert.equal(call(review, '', { ...example, deniedPath: 'b.md' }).error, 'out_of_scope');
  assert.equal(call(review, '', { ...example, readFailure: { path: 'b.md', status: 'version_mismatch' } }).error, 'stale_input');
  assert.equal(call(review, '', { ...example, wrongBytesPath: 'b.md' }).error, 'unavailable');
  assert.equal(call(review, '', { ...example, readFailure: { path: 'a.js', status: 'unavailable' } }).error, 'unavailable');
});

test('statically installed production ports enumerate and resume a managed snapshot in the same workspace', t => {
  const call = installation('接续工作区');
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config)).result.result, 'applied');
  call(command, goal, { stopBetweenPages: true }, 79);
  const [pending] = call(['status'], '', { current: 'updated' }).result.tasks;
  assert.equal(pending.progress.listed, 1);
  assert.equal(pending.progress.phase, 'listing');
  const completed = call(['resume', pending.task], '', { current: 'updated' });
  const original = completed.result;
  assert.equal(original.result, 'waiting_for_analysis');
  assert.equal(original.sources[0].version, 'initial');
  assert.ok(completed.calls.filter(([op]) => op === 'list').every(([, revision]) => revision === 'initial'));
  assert.deepEqual(original.inventory.filter(row => row.path === 'feed.flow' && row.kind === 'exit').map(row => row.returns), ['WAIT', 'READY']);
  assert.ok(original.inventory.some(row => row.kind === 'event' && row.effect === 'write' && row.on === 'crate.state'));
  assert.ok(original.inventory.some(row => row.kind === 'use' && row.uses === 'dispatch'));
  const work = original.items.find(row => row.advice?.claims.length);
  assert.equal(work.advice.guidance[0].text, '独立核对还件窗口');
  const step = call(['resume', original.task, '--item', work.item]).result.next;
  const native = call(['submit', original.task, '--item', work.item, '--file', '-'], JSON.stringify({
    workspace: original.workspace, task: original.task, item: work.item, input: step.input, revision: 0, claims: work.advice.claims,
  }));
  assert.equal(native.result.revision, 1);
  const read = ['read', original.task, '--item', work.item, '--source', 'catalog', '--path', 'feed.flow'];
  assert.match(call(read, '', { current: 'updated' }).result.content, /route pack/);
  assert.equal(call(read, '', { denied: true }).error, 'out_of_scope');
  assert.equal(call(read, '', { noHistory: true, current: 'updated' }).error, 'stale_input');
  assert.equal(call(read, '', { scope: 'withdrawn-scope' }).error, 'out_of_scope');
  assert.equal(call(read, '', { wrongBytes: true }).error, 'unavailable');

  const newer = call([...command, '--previous', original.task], goal, { current: 'updated' });
  const difference = newer.result.incremental.sourceDifferences[0];
  assert.equal(difference.status, 'ok');
  assert.deepEqual(difference.changes.map(row => row.kind), ['renamed', 'changed', 'removed', 'added']);
  assert.ok(newer.result.incremental.work.find(row => row.previous === work.item)?.reasons.includes('证据位置变化'));
  assert.equal(newer.calls.filter(([op]) => op === 'diff').length, 2);
  const missing = call([...command, '--previous', original.task], goal, { current: 'updated', noDiff: true });
  assert.equal(missing.result.incremental.sourceDifferences[0].status, 'partial');
  const unverified = missing.result.incremental.work.find(row => row.previous === work.item);
  assert.equal(unverified.item, undefined);
  assert.ok(unverified.reasons.includes('受管来源差异未查全'));
  const incomplete = call([...command, '--previous', original.task], goal, { current: 'updated', omitDiff: true });
  assert.equal(incomplete.result.incremental.sourceDifferences[0].status, 'partial');
  const historyLost = call([...command, '--previous', original.task], goal, { current: 'updated', noHistory: true });
  assert.equal(historyLost.error, undefined);
  assert.equal(historyLost.result.result, 'waiting_for_analysis');
  assert.equal(historyLost.result.incremental.sourceDifferences[0].status, 'partial');
  assert.ok(historyLost.result.incremental.work.find(row => row.previous === work.item)?.reasons.includes('受管来源差异未查全'));
  const denied = call([...command, '--previous', original.task], goal, { current: 'updated', denyHistory: true }).result;
  assert.equal(denied.result, 'waiting_for_analysis');
  assert.equal(denied.incremental, undefined);
  assert.ok(!JSON.stringify(denied).includes('"initial"'));
  t.diagnostic(JSON.stringify({ pending: pending.progress, fixed: original.sources[0].version,
    diff: difference, cases: ['denied', 'missing_history', 'scope change', 'altered text', 'unverified difference'] }));
});

test('managed empty and partial coverage remain distinct, and a facts adapter cannot confer approval', () => {
  const call = installation('覆盖工作区');
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config), { unbound: true }).result.result, 'unavailable');
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config)).result.result, 'applied');
  const empty = call(command, goal, { current: 'empty' }).result;
  assert.deepEqual(empty.inventory, []);
  assert.ok(!empty.gaps.some(gap => gap.includes('未覆盖')));
  const partial = call(command, goal, { current: 'empty', partial: true }).result;
  assert.ok(call(['resume', partial.task, '--independent'], '', { current: 'empty' }).result.gaps
    .some(gap => gap.includes('未覆盖')));
  const badPage = call(command, goal, { current: 'updated', wrongVersion: true });
  // A wrong page at a pinned revision is tested through a persisted older checkpoint.
  assert.equal(badPage.result.sources[0].version, 'updated');
  const bad = call(command, goal, { selfApprove: true }).result;
  const work = bad.items.find(row => row.advice?.limitation);
  assert.equal(work.advice.claims.length, 0);
  assert.equal(work.advice.guidance[0].text, '独立核对还件窗口');
  assert.ok(bad.inventory.some(row => row.kind === 'exit' && row.returns === 'WAIT'));
  const independent = call(command, goal, { badGuidance: true }).result.items.find(row => row.advice?.limitation);
  assert.equal(independent.advice.guidance.length, 0);
  assert.ok(independent.advice.claims.length);
  call(command, goal, { stopBetweenPages: true }, 79);
  const pending = call(['status']).result.tasks.find(item => item.result === 'waiting_for_scan');
  assert.equal(call(['resume', pending.task], '', { current: 'updated', wrongVersion: true }).error, 'stale_input');
});


test('a legacy path grant and the versioned source can share an existing workspace', () => {
  const call = installation('同根组合');
  writeFileSync(join(call.root, 'kb.sources.json'), JSON.stringify({
    format: 1, version: 'legacy-installation', sources: [{ id: 'local', version: 'issued-paths', paths: ['included.md'] }],
  }));
  const local = { id: 'local', kind: 'directory', root: '../本地 资料' };
  const old = call(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources: [local] })).result;
  const before = call(['build', '--source', 'local', '--goal-file', '-'], goal).result;
  assert.equal(before.sources[0].selection, 'issued-paths');
  const expanded = call(['init', '--config-file', '-', '--apply'],
    JSON.stringify({ format: 1, sources: [local, { id: 'catalog', kind: 'managed' }] })).result;
  assert.equal(expanded.workspace, old.workspace);
  const combined = call([...command, '--source', 'local', '--previous', before.task], goal).result;
  assert.ok(combined.inventory.some(row => row.source === 'local' && row.path === 'included.md'));
  assert.ok(combined.inventory.some(row => row.source === 'catalog' && row.path === 'feed.flow'));
  assert.ok(!JSON.stringify(combined).includes('excluded.md'));
  assert.equal(combined.incremental.previous, before.task);
  assert.ok(combined.incremental.work.some(row => row.reasons.includes('来源范围变化')));
});


test('oversize managed members record coverage while ordinary changes remain usable', t => {
  const call = installation('超限来源');
  const initial = { example: 'size' };
  const updated = { ...initial, current: 'updated' };
  assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config), initial).result.result, 'applied');
  const before = call(command, goal, initial).result;
  assert.ok(before.ranges.some(row => row.path === 'large.md' && row.status === 'partial'));
  const readable = call(command, goal, initial).result;
  const read = (task, lines = '1-1') => ['read', task.task, '--item', task.next.item,
    '--source', 'catalog', '--path', 'large.md', '--lines', lines];
  const fixed = call(read(readable), '', updated).result;
  assert.equal(fixed.result, 'ok');
  assert.equal(fixed.version, 'initial');
  assert.equal(fixed.content, '# 冻结原文');
  assert.equal(call(read(readable, '2-2'), '', updated).error, 'unavailable');
  assert.equal(call(read(readable), '', { ...updated, denyHistory: true }).error, 'out_of_scope');
  const compare = extra => call([...command, '--previous', before.task], goal, { ...updated, ...extra });
  function verify(result) {
    assert.equal(result.error, undefined);
    const latest = result.result;
    assert.equal(latest.result, 'waiting_for_analysis');
    const diff = latest.incremental.sourceDifferences[0];
    assert.equal(diff.status, 'partial');
    assert.ok(diff.changes.some(row => row.kind === 'changed' && row.after === 'normal.md'));
    assert.ok(latest.ranges.some(row => row.path === 'normal.md' && row.status === 'scanned'));
    assert.ok(latest.ranges.some(row => row.path === 'grow.md' && row.status === 'partial'));
    assert.ok(latest.ranges.some(row => row.path === 'shrink.md' && row.status === 'scanned'));
    const oversized = new Set(['initial:shrink.md', 'initial:large.md', 'updated:grow.md', 'updated:large.md']);
    assert.equal(result.calls.some(([op, version, path]) => op === 'read' && oversized.has(version + ':' + path)), false);
    assert.ok(result.calls.some(([op, version, path]) => op === 'read' && version === 'initial' && path === 'grow.md'));
    return diff;
  }
  const sealed = verify(compare());
  // Earlier checkpoints stored a skip reason and path, without a remote descriptor for oversize entries.
  const db = new DatabaseSync(join(call.root, '.kb', 'tasks.sqlite'));
  try {
    for (const path of ['large.md', 'shrink.md']) {
      const row = db.prepare('SELECT data FROM scan_members WHERE task=? AND path=?').get(before.task, path);
      const entry = JSON.parse(row.data);
      assert.equal(entry.key, null);
      assert.match(entry.skipped, /超过/);
      delete entry.remote;
      db.prepare('UPDATE scan_members SET data=? WHERE task=? AND path=?').run(JSON.stringify(entry), before.task, path);
    }
  } finally {
    db.close();
  }
  const priorShape = verify(compare());
  assert.equal(call(read(before), '', updated).error, 'unavailable');
  assert.equal(compare({ ghost: true }).error, 'unavailable');
  t.diagnostic(JSON.stringify({ sealed, earlierCheckpoint: priorShape, unlistedDiffBlocked: true }));
});

test('a managed rename can reuse a path on either side while preserving explicit lineage', async t => {
  const itemsAt = (result, path) => Object.fromEntries(result.inventory
    .filter(row => row.path === path && row.kind === 'exit')
    .map(exit => [exit.returns, result.items.find(item => item.rows.includes(exit.id)).item]));
  const profiles = ['archive', 'overwrite'].flatMap(example => [false, true].map(pathLocator => ({ example, pathLocator })));
  profiles.push({ example: 'archive', pathLocator: true, onlyAdded: true });
  for (const { onlyAdded, ...initial } of profiles) {
    const name = initial.example + ' with ' + (initial.pathLocator ? 'path' : 'stable') + ' locator';
    await t.test(onlyAdded ? name + ' and incomplete diff' : name, () => {
      const { example } = initial;
      const call = installation('rename ' + name + ' ' + Boolean(onlyAdded));
      const updated = { ...initial, current: 'updated', onlyAdded };
      assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify(config), initial).result.result, 'applied');
      const before = call(command, goal, initial).result;
      const oldPath = example === 'archive' ? 'current.flow' : 'incoming.flow';
      const movedPath = example === 'archive' ? 'archive.flow' : 'current.flow';
      const old = itemsAt(before, oldPath);
      assert.deepEqual(Object.keys(old).sort(), ['READY', 'WAIT']);
      const reply = call([...command, '--previous', before.task], goal, updated);
      assert.equal(reply.error, undefined);
      const latest = reply.result;
      const successor = prior => latest.incremental.work.find(row => row.previous === prior).item;
      assert.equal(latest.incremental.sourceDifferences[0].status, onlyAdded ? 'partial' : 'ok');
      if (onlyAdded) {
        assert.ok(latest.incremental.work.every(row => row.reasons.includes('受管来源差异未查全')));
        for (const outcome of ['WAIT', 'READY']) {
          assert.equal(successor(old[outcome]), undefined, outcome + ' must remain unlinked in a partial diff');
        }
        assert.deepEqual(latest.incremental.added.slice().sort(), latest.items.map(item => item.item).sort());
        return;
      }
      const moved = itemsAt(latest, movedPath);
      for (const outcome of ['WAIT', 'READY']) {
        assert.ok(moved[outcome]);
        assert.equal(successor(old[outcome]), moved[outcome], outcome + ' must follow the explicit rename');
      }
      if (example === 'archive') {
        const replacement = latest.items.filter(item => item.investigation?.path === 'current.flow').map(item => item.item);
        assert.deepEqual(latest.incremental.added.slice().sort(),
          [...Object.values(itemsAt(latest, 'current.flow')), ...replacement].sort());
        for (const item of before.items.filter(item => item.investigation?.path === oldPath)) {
          assert.equal(latest.items.find(row => row.item === successor(item.item))?.investigation.path, movedPath);
        }
      } else {
        const removed = itemsAt(before, 'current.flow');
        assert.deepEqual(Object.keys(removed).sort(), ['READY', 'WAIT']);
        for (const outcome of ['WAIT', 'READY']) {
          assert.equal(successor(removed[outcome]), undefined, outcome + ' must remain unlinked after removal');
        }
        assert.deepEqual(latest.incremental.added, []);
      }
    });
  }
});
