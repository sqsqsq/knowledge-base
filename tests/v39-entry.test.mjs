import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { integrationVersion, json, launch, load, unpackProducts } from './fixtures/v32/workspace.mjs';

const sourceId = 'records';
const path = 'sorting.mjs';

function claimedQuestion(original, probe) {
  const first = Number(original.current.at.lines.split('-')[0]);
  const lines = original.content.split(/\r?\n/u);
  const selected = probe.sites.flatMap(site => {
    assert.equal(site.source, original.source);
    assert.equal(site.path, original.path);
    assert.equal(site.version, original.version);
    const [start, end] = site.lines.split('-').map(Number);
    return lines.slice(start - first, end - first + 1);
  }).join('\n');
  const markers = selected.includes('if (!slot)') ? ['if (!slot)', 'batch.dest = slot.code'] :
    ['this.permits(batch)', 'batch.label = label.code'];
  assert.ok(markers.every(marker => selected.includes(marker)), selected);
  return markers;
}

async function verifySelection(task, check, markers, runPage) {
  assert.equal(check?.v, 'kb.use-check/1');
  const items = new Map(check.items?.map(row => [row.id, row]));
  for (const action of check.next ?? []) for (const position of action.locate ?? []) {
    const detail = await runPage(['try-read', task, '--check', '--section', position.section, '--cursor', position.cursor,
      '--request-file', '-'], { at: check.at });
    const item = Object.fromEntries(detail.review.records.map(({ key, value }) => [key, value]));
    assert.equal(item.id, position.id);
    items.set(item.id, item);
  }
  assert.ok([...items.values()].some(row => row.kind === 'source' && row.observation === 'present' &&
    markers.every(marker => row.after?.excerpts?.some(part => part.original.includes(marker)))),
  JSON.stringify([...items.values()]));
}

test('installed entry points continue a displayed probe under the original authority', async t => {
  const products = unpackProducts(t);
  const sandbox = products.sandbox('sorting');
  const { run, w, root } = sandbox;
  const work = json(join(w, 'kit/version.json'));
  const access = json(join(products.access, 'release.json'));
  const manifest = json(new URL('../package.json', import.meta.url));
  assert.equal(work.version, manifest.version);
  assert.equal(access.version, work.version);
  assert.deepEqual(access.source, work.source);
  assert.ok(!Object.hasOwn(access, 'useCheckV'));

  const script = join(root, path);
  writeFileSync(script, `export class Sorter {
  place(batch) {
    const slot = this.readySlot;
    if (!slot) return null;
    batch.dest = slot.code;
    return batch;
  }
  seal(batch) {
    if (this.permits(batch)) {
      const label = this.pack(batch);
      batch.label = label.code;
    }
    return batch;
  }
  load(queue) {
    this.readySlot = queue.find(slot => slot.enabled && !slot.closed) ?? null;
  }
  permits(batch) { return batch.verified && !batch.disputed; }
  pack(batch) { return { code: batch.counter }; }
}
`);
  const guide = join(root, 'labels.md');
  writeFileSync(guide, '# 封签记录\n\n交回凭条时保留原编号。\n');
  sandbox.init([sandbox.source(sourceId, { [path]: script, 'labels.md': guide })]);
  const build = goal => run(['build', '--source', sourceId, '--goal-file', '-'], goal);
  const opened = build('纸格如何选槽并封签？');
  const { task } = opened;
  const read = lines => run(['read', task, '--item', opened.next.item, '--source', sourceId, '--path', path, '--lines', lines]);
  const original = read('1-13');
  const syntax = /--check --evidence ([a-f0-9]{64}) --probe ([a-f0-9]{64}) --json/u;
  const action = original.useCheck?.next.find(row => syntax.test(row.reason));
  const command = action?.reason.match(syntax);
  assert.ok(command, JSON.stringify(original.useCheck));
  const [, evidence, chosen] = command;
  assert.equal(evidence, original.evidence);
  const displayed = original.current.probes?.find(row => row.id === chosen);
  assert.ok(displayed && action.items.includes(chosen));
  const markers = claimedQuestion(original, displayed.probe);
  const otherRead = read('18-19');
  const check = ['try-read', task, '--check'];
  const shorthand = [...check, '--evidence', original.evidence, '--probe', chosen];
  const bodyArgs = [...check, '--request-file', '-'];
  const different = 'f'.repeat(64);

  await t.test('ordinary shorthand and full requests preserve the same selected question', async () => {
    const range = run([...check, '--evidence', original.evidence]);
    assert.equal(range.useCheck?.v, 'kb.use-check/1');
    const precise = run(shorthand);
    await verifySelection(task, precise.useCheck, markers, run);
    const body = { requestId: 'selected', at: precise.useCheck.at, sources: [original.evidence], probe: chosen };
    const confirmed = run(bodyArgs, body);
    await verifySelection(task, confirmed.useCheck, markers, run);
    assert.deepEqual(run(bodyArgs, body).useCheck, confirmed.useCheck);
    assert.equal(run(bodyArgs, { ...body, probe: different }, 2).result, 'invalid_arguments');

    for (const args of [
      [...check, '--probe', chosen],
      shorthand.filter(flag => flag !== '--check'),
      [...shorthand, '--request-file', '-'],
      [...shorthand, '--section', '/items'],
      [...shorthand, '--cursor', 'older'],
      [...check, '--evidence', original.evidence, '--probe', '1-13'],
      ['status', task, '--probe', chosen],
    ]) assert.equal(run(args, undefined, 2).result, 'invalid_arguments');
    for (const input of [{ ...body, sources: undefined }, { ...body, sources: [original.evidence, otherRead.evidence] },
      { ...body, cursor: 'older' }, { ...body, probe: '1-13' }, { ...body, sources: ['sorting.mjs'] }]) {
      assert.equal(run(bodyArgs, input, 2).result, 'invalid_arguments');
    }
    assert.equal(run([...check, '--section', '/items', '--request-file', '-'], { at: body.at, probe: chosen }, 2).result,
      'invalid_arguments');
    assert.equal(run([...check, '--evidence', otherRead.evidence, '--probe', chosen], undefined, 4).result, 'stale_input');
    const foreign = build('另一任务复核纸格使用');
    assert.equal(run(['try-read', foreign.task, '--check', '--evidence', original.evidence, '--probe', chosen], undefined, 3).result,
      'out_of_scope');
  });

  await t.test('managed full requests use the live authorization, and the managed shorthand is refused', async () => {
    const { assembleManagedWorkspace } = await load(w, 'api/managed-workspace');
    const workItem = opened.items.find(row => row.item !== opened.next.item)?.item;
    assert.ok(workItem);
    let investigate = true;
    const checkedItems = new Set();
    const inactive = () => ({ status: 'raw', reason: 'inactive' });
    const managed = assembleManagedWorkspace(w, { version: integrationVersion }, { select: inactive, recheck: inactive }, {
      conventionWorkspaceV: 1,
      grant(pin, operation) {
        if (operation === 'investigate') {
          checkedItems.add(pin.item);
          if (pin.item === workItem && !investigate) return;
        }
        if (operation === 'review' || operation === 'investigate') return { actor: 'switchable-reviewer', scope: 'synthetic-sorting' };
      },
    });
    const call = (args, body) => managed.run(args, body === undefined ? '' : JSON.stringify(body));
    await assert.rejects(call(shorthand), /Invalid trial request or author check/u);
    const child = await call(['read', task, '--item', workItem, '--source', sourceId, '--path', path, '--lines', '2-7']);
    assert.ok(child.evidence && child.evidence !== original.evidence && child.evidence !== otherRead.evidence);
    const childProbe = child.current.probes?.find(row => row.probe.direction === 'input');
    assert.ok(childProbe, JSON.stringify(child.current));
    const current = (await call(check)).useCheck;
    const body = { requestId: 'managed-selection', at: current.at, sources: [child.evidence], probe: childProbe.id };
    checkedItems.clear();
    const permitted = await call(bodyArgs, body);
    assert.ok(checkedItems.has(workItem) && checkedItems.has(opened.next.item));
    await verifySelection(task, permitted.useCheck, claimedQuestion(child, childProbe.probe), call);
    assert.deepEqual((await call(bodyArgs, body)).useCheck, permitted.useCheck);
    investigate = false;
    await assert.rejects(call(bodyArgs, body), error => ['stale_input', 'out_of_scope'].includes(error.result));
    await assert.rejects(call([...check, '--section', '/items', '--request-file', '-'], { at: permitted.useCheck.at }),
      error => ['stale_input', 'out_of_scope'].includes(error.result));
  });
});
