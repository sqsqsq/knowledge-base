import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { author } from './fixtures/v32/workspace.mjs';

const stage = mkdtempSync(join(tmpdir(), 'kb-v39-runtime-'));
after(() => rmSync(stage, { recursive: true, force: true }));
let archive;
const lane = (entry, qualify, create) => [
  'export function ' + entry + '(request, receiver) {',
  '  if (' + qualify + '(request)) {',
  '    const tracked = ' + create + '(request);',
  '    receiver.store(tracked.code);',
  '  }',
  '}',
];
const body = [
  "import { permitsLoad, makeLoad, permitsNote, makeNote } from './conditions.mjs';",
  ...lane('load', 'permitsLoad', 'makeLoad'), '',
  ...lane('note', 'permitsNote', 'makeNote'), '',
].join('\n');

async function fixture(label) {
  const f = createTrial(join(stage, label), archive ??= packageWorkspace(stage));
  writeFileSync(join(f.publicRoot, 'station.mjs'), body);
  writeFileSync(join(f.publicRoot, 'conditions.mjs'), [
    'export function permitsLoad(request) { return request.ready && !request.suspended; }',
    'export function makeLoad(request) { return request.load; }',
    'export function permitsNote(request) { return request.checked && !request.archived; }',
    'export function makeNote(request) { return request.note; }', '',
  ].join('\n'));
  writeFileSync(join(f.publicRoot, 'index.txt'), '凡登记均另记核对时间。\n');
  const kit = name => import(pathToFileURL(join(f.w, 'kit', name + '.mjs')).href);
  const config = { format: 1, knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
    sources: [{ id: 'station', kind: 'directory', root: f.publicRoot }] };
  return { ...f, kit, config };
}

function useLongConditions(f) {
  const comment = '/* ' + 'x'.repeat(13_000) + ' */';
  writeFileSync(join(f.publicRoot, 'conditions.mjs'), [
    'export function permitsLoad(request) { return request.ready && !request.suspended; ' + comment + ' }',
    'export function makeLoad(request) { return request.load; }',
    'export function permitsNote(request) { return request.checked && !request.archived; ' + comment + ' }',
    'export function makeNote(request) { return request.note; }', '',
  ].join('\n'));
}

function localRead(run, task, item, path = 'station.mjs', lines = '2-14') {
  return run(['read', task, '--item', item, '--source', 'station', '--path', path, '--lines', lines]);
}

async function openItems(run, task, summary) {
  const items = new Map((summary.items ?? []).map(item => [item.id, item]));
  for (const action of summary.next ?? []) for (const location of action.locate ?? []) {
    const response = await run(['try-read', task, '--check', '--section', location.section, '--cursor', location.cursor,
      '--request-file', '-'], { at: summary.at });
    const row = Object.fromEntries(response.review.records.map(record => [record.key, record.value]));
    assert.equal(row.id, location.id);
    items.set(row.id, row);
  }
  return (summary.next ?? []).flatMap(action => action.items).map(id => items.get(id));
}

function selectedOperation(read) {
  const row = read.current.probes[0];
  const bits = row.probe.sites.flatMap(site => {
    if (site.path !== read.path) return [];
    const [begin, end] = site.lines.split('-').map(Number);
    return body.split('\n').slice(begin - 1, end);
  }).join('\n');
  if (bits.includes('permitsLoad(request)') && bits.includes('makeLoad(request)')) {
    return { row, expected: 'request.ready && !request.suspended', other: 'request.checked && !request.archived' };
  }
  assert.match(bits, /permitsNote\(request\)/);
  assert.match(bits, /makeNote\(request\)/);
  return { row, expected: 'request.checked && !request.archived', other: 'request.ready && !request.suspended' };
}

function includesOriginal(item, text) { return item?.after?.excerpts?.some(excerpt => excerpt.original.includes(text)); }

function writeAuxiliary(f) {
  writeFileSync(join(f.publicRoot, 'panel.py'), [
    'class Panel:', '    def update(self, choices):', '        available = [row for row in choices if row.enabled]',
    '        self.current = available[0] if available else None', '', '    def render(self, holder):',
    '        choice = self.current', '        if not choice:', '            return None', '        holder.label = choice.name',
    '        return holder', '',
  ].join('\n'));
}

test('a saved local claim keeps its own registered basis in default discovery without opening the candidate read view', async t => {
  for (const [label, identity, reverse, submit, mixed] of [
    ['identity', true, false, false, false], ['local', false, false, false, false],
    ['local-reverse', false, true, false, false], ['legacy', false, true, true, false],
    ['mixed-write', false, false, false, true], ['mixed-submit', false, true, true, true],
  ]) await t.test(label, async () => {
    const f = await fixture('written-' + label);
    const { assemble } = await f.kit('api/workspace');
    writeAuxiliary(f);
    const sdk = assemble(f.w, { version: 'v39-written-evidence' });
    const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
    run(['init', '--config-file', '-', '--apply'], { ...f.config, ...(identity ? {
      authoring: { identity: { strategy: 'anchored-local/1', namespace: 'station', period: 'current' } },
    } : {}) });
    const name = '展室登记';
    const ordinary = '满足登记条件后，将生成记录的编号移交。';
    const documentText = '展室登记采用当班说明作为值守目录。';
    const built = run(['build', '--source', 'station', '--goal-file', '-'], '说明' + name);
    const { task, workspace, next: { item } } = built;
    const handbook = localRead(run, task, item, 'index.txt', '1-1');
    let other;
    const helpers = () => {
      other = localRead(run, task, item, 'station.mjs', '2-7');
      localRead(run, task, item, 'panel.py', '6-11');
    };
    if (!reverse) helpers();
    const main = localRead(run, task, item, 'station.mjs', '9-14');
    if (reverse) helpers();
    assert.ok(main.evidence);
    let saved;
    if (submit) {
      const input = localRead(run, task, item, 'station.mjs', '9-14');
      saved = run(['submit', task, '--item', item, '--file', '-'], {
        workspace, task, item, revision: input.revision, input: input.input,
        claims: [{ subject: name, kind: 'implementation', scope: '当前流程', text: ordinary, evidence: [main.evidence] },
          ...mixed ? [{ subject: name, kind: 'document', scope: '值守', text: documentText, evidence: [handbook.evidence] }] : []],
      });
      assert.equal(saved.result, 'accepted', JSON.stringify(saved).slice(0, 2500));
    } else {
      const editor = author(run, task);
      saved = editor.write(editor.form('first', [
        ['record', 'object', { item, type: 'Capability', name, anchor: 'note', basis: main.evidence }],
        ...mixed ? [['handbook', 'claim', { item, target: '@record', kind: 'document', text: documentText, basis: handbook.evidence }]] : [],
        ['operation', 'claim', { item, target: '@record', kind: 'implementation', text: ordinary, basis: main.evidence }],
      ]));
      assert.ok(saved.items.some(row => row.id === 'operation' && row.status === 'saved'), JSON.stringify(saved).slice(0, 2500));
    }
    assert.equal(saved.useCheck?.subject, identity || mixed ? 'candidate' : 'baseline');
    const actual = (await openItems(run, task, saved.useCheck)).find(item => item?.probe?.sites.length > 1);
    assert.ok(includesOriginal(actual, 'request.checked && !request.archived'), JSON.stringify(actual));
    assert.ok(!includesOriginal(actual, 'request.ready && !request.suspended'));
    if (!identity) {
      const page = run(['try-read', task, '--check', '--section', '/items', '--request-file', '-'], { at: saved.useCheck.at });
      assert.ok(page.review.records.every(({ value }) => value.kind !== 'readback' ||
        !value.after?.fragments?.some(fragment => fragment.text === ordinary)));
      if (mixed) {
        const readable = run(['try-read', task, '--request-file', '-'], { op: 'ask', requestId: 'visible-document',
          questions: [{ id: 'description', question: documentText, role: '值守人员', purpose: 'explain' }] });
        assert.ok(JSON.stringify(readable).includes(documentText));
        assert.ok(!JSON.stringify(readable).includes(ordinary));
      }
    }
    if (label === 'local') {
      const target = saved.items.find(row => row.id === 'operation').ref;
      const editor = author(run, task);
      const replaced = editor.write(editor.form('replace', [
        ['updated', 'replace', { item, target, text: '改按装载流程核实再传递编号。', basis: other.evidence }],
      ]));
      assert.ok(replaced.items.some(row => row.id === 'updated' && row.status === 'saved'));
      const now = (await openItems(run, task, replaced.useCheck)).find(item => item?.probe?.sites.length > 1);
      assert.ok(includesOriginal(now, 'request.ready && !request.suspended'));
      assert.ok(!includesOriginal(now, 'request.checked && !request.archived'));
    }
  });
});

test('default discovery does not use the private local claim in a managed work item as a draft preference', async () => {
  const f = await fixture('written-managed');
  writeAuxiliary(f);
  const { assembleManagedWorkspace } = await f.kit('api/managed-workspace');
  const raw = () => ({ status: 'raw', reason: 'inactive' });
  const sdk = assembleManagedWorkspace(f.w, { version: 'v39-written-managed' }, { select: raw, recheck: raw }, {
    conventionWorkspaceV: 1, grant: () => ({ actor: 'author', scope: 'authorized-station' }),
  });
  const run = (args, input = '') => sdk.run(args, typeof input === 'string' ? input : JSON.stringify(input));
  await run(['init', '--config-file', '-', '--apply'], f.config);
  const { task, next: { item } } = await run(['build', '--source', 'station', '--goal-file', '-'], '说明展室登记');
  await localRead(run, task, item, 'station.mjs', '2-7');
  await localRead(run, task, item, 'panel.py', '6-11');
  const main = await localRead(run, task, item, 'station.mjs', '9-14');
  const review = await run(['review', task, '--summary']);
  const editor = author(run, task);
  const saved = await editor.write(editor.form('first', [
    ['record', 'object', { item, type: 'Capability', name: '展室登记', anchor: 'note', basis: main.evidence }],
    ['operation', 'claim', { item, target: '@record', kind: 'implementation', text: '核对后移交登记编号。', basis: main.evidence }],
  ], { at: review.writeRevision }));
  assert.ok(saved.items.some(row => row.id === 'operation' && row.status === 'saved'), JSON.stringify(saved).slice(0, 2500));
  assert.equal(saved.useCheck?.subject, 'baseline');
  const actual = (await openItems(run, task, saved.useCheck)).find(item => item?.probe?.sites.length > 1);
  assert.ok(includesOriginal(actual, 'row.enabled'));
  const page = await run(['try-read', task, '--check', '--section', '/items', '--request-file', '-'], { at: saved.useCheck.at });
  assert.ok(page.review.records.every(({ value }) => value.kind !== 'readback' ||
    !value.after?.fragments?.some(fragment => fragment.text === '核对后移交登记编号。')));
});

test('regular evidence and its selected local issue survive unrelated reads and reject another segment’s issue', async () => {
  const f = await fixture('regular');
  const { assemble } = await f.kit('api/workspace');
  const ports = { version: 'v39-runtime-regular' };
  const sdk = assemble(f.w, ports);
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], f.config);
  const built = run(['build', '--source', 'station', '--goal-file', '-'], '说明登记后怎样保存');
  const { task, next: { item } } = built;
  const actual = localRead(run, task, item);
  const { row, expected, other } = selectedOperation(actual);
  assert.ok(row.relation);
  localRead(run, task, item, 'index.txt', '1-1');
  const check = ['try-read', task, '--check', '--evidence', actual.evidence];
  assert.equal(run(check).result, 'ok');
  const focus = [...check, '--probe', row.id];
  const reopened = assemble(f.w, ports);
  const reopenedRun = (args, input = '') => reopened(args, typeof input === 'string' ? input : JSON.stringify(input));
  const chosen = reopenedRun(focus).useCheck;
  assert.ok(chosen?.at);
  const shown = await openItems(reopenedRun, task, chosen);
  const answer = shown.find(item => item?.probe);
  assert.ok(includesOriginal(answer, expected), JSON.stringify(shown).slice(0, 4500));
  assert.ok(!includesOriginal(answer, other));
  assert.notEqual(answer.id, row.id, 'adding the implementation changes the expanded evidence identity');
  assert.deepEqual(reopenedRun(focus).useCheck, chosen);
  const otherRange = expected.includes('checked') ? '2-7' : '9-14';
  const otherRead = localRead(run, task, item, 'station.mjs', otherRange);
  const otherProbe = otherRead.current.probes[0].id;
  assert.notEqual(otherProbe, row.id);
  assert.throws(() => reopenedRun([...check, '--probe', otherProbe]), { result: 'stale_input' });
  assert.throws(() => reopenedRun([...check, '--probe', 'a'.repeat(64)]), { result: 'stale_input' });
  const another = run(['build', '--source', 'station', '--goal-file', '-'], '核对另一个现场');
  assert.throws(() => reopenedRun(['try-read', another.task, '--check', '--evidence', actual.evidence, '--probe', row.id]),
    { result: 'out_of_scope' });
  writeFileSync(join(f.publicRoot, 'station.mjs'), body + '// changed after registration\n');
  assert.throws(() => reopenedRun(focus), { result: 'stale_input' });
});

test('an exact selection keeps its local operation visible when the implementation must continue in another batch', async () => {
  const f = await fixture('deferred');
  const { assemble } = await f.kit('api/workspace');
  writeFileSync(join(f.publicRoot, 'station.mjs'), body + '// ' + 'x'.repeat(250_000) + '\n');
  useLongConditions(f);
  const sdk = assemble(f.w, { version: 'v39-runtime-deferred' });
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], f.config);
  const { task, next: { item } } = run(['build', '--source', 'station', '--goal-file', '-'], '核对受理后的实际动作');
  const original = localRead(run, task, item, 'station.mjs', '2-15');
  assert.ok(Buffer.byteLength(original.content) > 250_000);
  const { row, expected, other } = selectedOperation(original);
  const first = run(['try-read', task, '--check', '--evidence', original.evidence, '--probe', row.id]).useCheck;
  assert.ok(first?.nextCursor);
  const local = (await openItems(run, task, first)).find(item => item?.probe);
  assert.ok(local?.probe.sites.every(site => site.path === original.path), JSON.stringify(first).slice(0, 2500));
  assert.ok(local.after.excerpts.some(row => row.original.includes(expected.includes('checked') ? 'permitsNote' : 'permitsLoad')));
  assert.ok(!includesOriginal(local, expected));
  assert.ok(local.summary.includes(row.probe.distinction));
  assert.match(local.summary, /尚未取齐/u);
  const continued = run(['try-read', task, '--check', '--request-file', '-'], {
    at: first.at, requestId: 'continue-precise', cursor: first.nextCursor,
  }).useCheck;
  assert.equal(continued.at, first.at);
  const actual = (await openItems(run, task, continued)).find(item => item?.probe);
  assert.ok(includesOriginal(actual, expected), JSON.stringify(continued).slice(0, 3600));
  assert.ok(!includesOriginal(actual, other));
  assert.ok(actual.after.clipped);
});

test('continuation keeps the newly selected issue while retaining the earlier comparison and receipt', async () => {
  const f = await fixture('switch-pending');
  const { assemble } = await f.kit('api/workspace');
  const wide = '// ' + 'x'.repeat(250_000);
  writeFileSync(join(f.publicRoot, 'station.mjs'), [
    "import { permitsLoad, makeLoad, permitsNote, makeNote } from './conditions.mjs';",
    wide, ...lane('load', 'permitsLoad', 'makeLoad'), ...lane('note', 'permitsNote', 'makeNote'), wide, '',
  ].join('\n'));
  useLongConditions(f);
  const sdk = assemble(f.w, { version: 'v39-runtime-switch' });
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], f.config);
  const { task, next: { item } } = run(['build', '--source', 'station', '--goal-file', '-'], '核对两种受理流程');
  const a = localRead(run, task, item, 'station.mjs', '2-8');
  const b = localRead(run, task, item, 'station.mjs', '9-15');
  const check = ['try-read', task, '--check'];
  const focus = evidence => run([...check, '--evidence', evidence.evidence, '--probe', evidence.current.probes[0].id]).useCheck;
  const first = focus(a);
  assert.ok(first.nextCursor);
  const firstItem = (await openItems(run, task, first)).find(item => item?.after?.preciseSelection);
  assert.ok(firstItem);
  const second = focus(b);
  assert.ok(second.nextCursor);
  assert.notEqual(second.at, first.at);
  const page = at => run([...check, '--section', '/items', '--request-file', '-'], { at }).review.records.map(row => row.value);
  const retained = page(second.at).find(row => row.id === firstItem.id);
  assert.ok(includesOriginal(retained, 'permitsLoad(request)'));
  assert.equal(retained.after.preciseSelection, undefined, 'a retained comparison cannot stay active after a new selection');
  assert.equal(page(first.at).find(row => row.id === firstItem.id).after.preciseSelection.probe, a.current.probes[0].id);
  const resumed = run([...check, '--request-file', '-'], { at: second.at, requestId: 'continue-note', cursor: second.nextCursor }).useCheck;
  const primary = (await openItems(run, task, resumed)).find(item => item?.probe);
  assert.equal(primary?.after.preciseSelection.probe, b.current.probes[0].id);
  assert.ok(includesOriginal(primary, 'request.checked && !request.archived'));
});

test('an exact inquiry retains the qualified implementation and names the missing side', async () => {
  const f = await fixture('locally-qualified');
  const { assemble } = await f.kit('api/workspace');
  const original = [
    'function verified(load) { return load.counted && !load.frozen; }',
    'export function send(load, shelf) {',
    '  if (verified(load)) {',
    '    const ticket = fetchTicket(load);',
    '    shelf.store(ticket.code);',
    '  }',
    '}', '',
  ].join('\n');
  writeFileSync(join(f.publicRoot, 'station.mjs'), original);
  const sdk = assemble(f.w, { version: 'v39-runtime-local' });
  const run = (args, input = '') => sdk(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], f.config);
  const { task, next: { item } } = run(['build', '--source', 'station', '--goal-file', '-'], '核对产出后登记');
  const read = localRead(run, task, item, 'station.mjs', '1-7');
  const local = read.current.probes[0];
  assert.match(local.probe.distinction, /未附产出实现原式/u);
  const summary = run(['try-read', task, '--check', '--evidence', read.evidence, '--probe', local.id]).useCheck;
  const selected = (await openItems(run, task, summary)).find(item => item?.probe);
  assert.ok(includesOriginal(selected, 'load.counted && !load.frozen'));
  assert.match(selected.summary, /未附产出实现原式/u);
  assert.match(selected.summary, /未新增/u);
  const action = summary.next.find(row => row.items.includes(selected.id));
  assert.match(action.reason, /未附产出实现原式/u);
});

test('a precise suggestion read inside a function is reproducible through the ordinary command', async () => {
  const f = await fixture('inside-function');
  writeFileSync(join(f.publicRoot, 'transfer.mjs'), [
    'function transfer(parcel, display) {',
    '  const units = parcel.units;',
    '  if (units > 2) {',
    '    display.forward(units);',
    '    return true;',
    '  }',
    '  display.retain(units);',
    '  return true;',
    '}', '',
  ].join('\n'));
  f.run(['init', '--config-file', '-', '--apply'], f.config);
  const built = f.run(['build', '--source', 'station', '--goal-file', '-'], '核对接收去向');
  const read = localRead(f.run, built.task, built.next.item, 'transfer.mjs', '2-8');
  const local = read.current.probes[0];
  assert.ok(local.relation);
  assert.ok(read.useCheck.next.some(action => action.reason.includes('--probe ' + local.id)));
  const summary = f.run(['try-read', built.task, '--check', '--evidence', read.evidence, '--probe', local.id]).useCheck;
  const shown = (await openItems(f.run, built.task, summary)).find(item => item?.probe);
  assert.equal(shown?.after.preciseSelection.probe, local.id);
  assert.ok(includesOriginal(shown, 'units > 2'));
  const localUse = local.probe.sites.flatMap(site => {
    const [from, until] = site.lines.split('-').map(Number);
    return read.content.split('\n').slice(from - 2, until - 1);
  }).find(line => line.includes('display.'));
  assert.match(localUse, /display\.(?:forward|retain)\(units\)/);
  assert.ok(includesOriginal(shown, localUse), JSON.stringify(shown));
});

test('managed exact questions keep the recorded choice and deny it after investigation is withdrawn', async () => {
  const f = await fixture('managed');
  const { assembleManagedWorkspace } = await f.kit('api/managed-workspace');
  const raw = () => ({ status: 'raw', reason: 'inactive' });
  let deniedItem;
  const managed = assembleManagedWorkspace(f.w, { version: 'v39-runtime-managed' }, { select: raw, recheck: raw }, {
    conventionWorkspaceV: 1, grant: (pin, kind) => kind === 'investigate' && pin.item === deniedItem ? undefined :
      { actor: 'author', scope: 'authorized-fixture' },
  });
  const run = (args, input = '') => managed.run(args, typeof input === 'string' ? input : JSON.stringify(input));
  await run(['init', '--config-file', '-', '--apply'], f.config);
  const built = await run(['build', '--source', 'station', '--goal-file', '-'], '查复核登记');
  const { task, next: { item } } = built;
  const work = built.items.find(work => work.item !== item);
  assert.ok(work, JSON.stringify(built.items));
  const actual = await localRead(run, task, work.item);
  const { row, expected, other } = selectedOperation(actual);
  const check = ['try-read', task, '--check', '--request-file', '-'];
  const current = await run(['try-read', task, '--check']);
  const request = { at: current.useCheck.at, requestId: 'precise', sources: [actual.evidence], probe: row.id };
  const chosen = (await run(check, request)).useCheck;
  const answer = (await openItems(run, task, chosen)).find(item => item?.probe);
  assert.ok(includesOriginal(answer, expected));
  assert.ok(!includesOriginal(answer, other));
  assert.deepEqual((await run(check, request)).useCheck, chosen);
  await assert.rejects(run(check, { ...request, probe: 'a'.repeat(64) }), { result: 'invalid_arguments' });
  deniedItem = work.item;
  await assert.rejects(run(check, request), { result: 'out_of_scope' });
  await assert.rejects(run(['try-read', task, '--check', '--section', '/items', '--request-file', '-'], { at: chosen.at }),
    { result: 'out_of_scope' });
  const fallback = (await run(['try-read', task, '--check'])).useCheck;
  assert.ok(fallback?.at);
  deniedItem = undefined;
  const restored = (await run(check, { ...request, at: fallback.at, requestId: 'restored' })).useCheck;
  const restoredChoice = (await openItems(run, task, restored)).find(item => item?.probe);
  assert.equal(restoredChoice?.after?.preciseSelection?.probe, row.id);
  assert.ok(includesOriginal(restoredChoice, expected));
});
