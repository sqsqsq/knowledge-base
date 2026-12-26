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
    assert.equal(result.calls.some(([op, , path]) => op === 'read' && ['grow.md', 'large.md'].includes(path)), false);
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
        assert.deepEqual(latest.incremental.added.slice().sort(), Object.values(itemsAt(latest, 'current.flow')).sort());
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
