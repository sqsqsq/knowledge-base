import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { author } from './fixtures/v32/workspace.mjs';

const staging = mkdtempSync(join(tmpdir(), 'kb-v37-runtime-'));
after(() => rmSync(staging, { recursive: true, force: true }));
let archive;
const kit = (fixture, name) => import(pathToFileURL(join(fixture.w, 'kit', name + '.mjs')).href);
function fixtureOf(name) { return createTrial(join(staging, name), archive ??= packageWorkspace(staging)); }

function actionItems(run, task, summary) {
  const items = [];
  for (const action of summary.next ?? []) for (const id of action.items) {
    const location = action.locate?.find(row => row.id === id);
    const item = location ? Object.fromEntries(run(['try-read', task, '--check', '--section', location.section,
      '--cursor', location.cursor, '--request-file', '-'], { at: summary.at }).review.records.map(row => [row.key, row.value])) :
      summary.items?.find(row => row.id === id);
    assert.equal(item?.id, id);
    items.push(item);
  }
  return items;
}

function details(run, task, at) {
  const items = [];
  let cursor;
  do {
    const { review } = run(['try-read', task, '--check', '--section', '/items', '--page-size', '20',
      ...(cursor ? ['--cursor', cursor] : []), '--request-file', '-'], { at });
    items.push(...review.records.map(row => row.value));
    cursor = review.nextCursor;
  } while (cursor);
  return items;
}

test('ordinary write offers two verified distinctions while its registered originals can continue', async () => {
  const f = fixtureOf('first-write');
  const { assemble } = await kit(f, 'api/workspace');
  const { storedEvidence } = await kit(f, 'knowledge/merge');
  const name = '陈列检查';
  const entryPath = 'checkin.mjs';
  const choicePath = 'stand.py';
  writeFileSync(join(f.publicRoot, entryPath), [
    '// ' + name, 'function checkin(load) {', '  const verified = qualify(load);',
    '  if (!verified) return null;', '  load.logged = true;', '  return load;', '}',
    'function qualify(load) {', '  return load.checked && !load.hold;', '}', '',
  ].join('\n'));
  writeFileSync(join(f.publicRoot, choicePath), [
    'class Stand:', '    def assign(self, places):', '        available = [place for place in places if place.serviced]',
    '        self.current = available[0] if available else None', '', '    def decorate(self, ticket):',
    '        place = self.current', '        if not place:', '            return None',
    '        ticket.shelf = place.label', '        return ticket', '',
  ].join('\n'));
  writeFileSync(join(f.publicRoot, 'notes.txt'), Array.from({ length: 12 }, (_, index) =>
    '台账第' + (index + 1) + '项按日送回。').join('\n') + '\n');
  const api = assemble(f.w, { version: 'v37-runtime-test' });
  const run = (args, input = '') => api(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
    sources: [{ id: 'hall', kind: 'directory', root: f.publicRoot }],
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'hall', period: 'current' } },
  });
  const { task, next: { item } } = run(['build', '--source', 'hall', '--goal-file', '-'], '说明' + name);
  const read = (path, lines) => {
    const reply = run(['read', task, '--item', item, '--source', 'hall', '--path', path, '--lines', lines]);
    assert.ok(reply.evidence);
    return reply;
  };
  const logged = Array.from({ length: 12 }, (_, index) => read('notes.txt', [index + 1, index + 1].join('-')));
  const choice = read(choicePath, '6-11');
  const entry = read(entryPath, '1-7');
  const editor = author(run, task);
  const claim = '完成检查后登记陈列状态。';
  const saved = editor.write(editor.form('first', [
    ['display', 'object', { item, name, type: 'Capability', anchor: name, basis: entry.evidence }],
    ['record', 'claim', { item, target: '@display', kind: 'observation', text: claim, basis: [entry.evidence, ...logged.map(row => row.evidence)] }],
  ]));
  const first = saved.useCheck;
  assert.equal(first?.subject, 'candidate', JSON.stringify(saved).slice(0, 1800));
  assert.ok(first.nextCursor);
  const firstActions = actionItems(run, task, first);
  const firstDetails = details(run, task, first.at);
  const natural = firstDetails.find(row => row.after?.route === 'natural' && row.after.fragments?.some(fragment => fragment.text === claim));
  assert.ok(natural?.refs.filter(ref => ref.includes('/evidence.')).length >= 8);
  assert.ok(firstDetails.some(row => row.kind === 'source' && !row.probe && row.position?.path === 'notes.txt'));
  const effect = rows => rows.find(row => row.probe?.direction === 'effect' && row.probe.sites[0].path === entryPath &&
    row.after.excerpts?.some(excerpt => excerpt.original.includes('load.checked && !load.hold')));
  const input = rows => rows.find(row => row.probe?.direction === 'input' && row.probe.sites[0].path === choicePath &&
    row.after.excerpts?.some(excerpt => excerpt.original.includes('available[0] if available else None')));
  assert.ok(input(firstActions), JSON.stringify(firstActions).slice(0, 3500));
  let summary = first;
  const cursors = new Set();
  while (summary.nextCursor) {
    assert.ok(!cursors.has(summary.nextCursor));
    cursors.add(summary.nextCursor);
    summary = run(['try-read', task, '--check']).useCheck;
    assert.equal(summary.at, first.at);
  }
  const complete = details(run, task, summary.at);
  assert.ok(effect(complete), JSON.stringify(complete.filter(item => item.probe).map(item => item.probe)).slice(0, 5500));
  const refs = new Set(complete.filter(row => row.kind === 'source' && !row.probe).flatMap(row => row.refs));
  for (const original of [...logged, choice, entry]) {
    assert.ok(refs.has(storedEvidence({ id: original.evidence, ...original.verified }).id));
  }
  assert.ok(effect(firstActions), 'the later verified result distinction was missing from the initial actions');
  assert.deepEqual(run(['try-read', task, '--check']).useCheck, summary);
});

test('the optional group uses remaining budget without spending a read on a covered original', async () => {
  const f = fixtureOf('bounded-groups');
  const { observeUseCheckSources } = await kit(f, 'app/production/use-check-sources');
  const { storedEvidence } = await kit(f, 'knowledge/merge');
  const { digest } = await kit(f, 'shared/values');
  const originals = new Map();
  function place(ref, content, path = ref, lines = '1-1', bytes = Buffer.byteLength(content)) {
    const source = { ref, bytes, position: { source: 'records', path, lines, version: 'sealed', snapshot: 'current', digest: digest(content) } };
    originals.set(ref, { source, content });
    return source;
  }
  const proof = place('range', 'first\nknown input\nlast', 'memo', '1-3');
  const inside = place('inside', 'known input', 'memo', '2-2');
  const trail = Array.from({ length: 6 }, (_, i) => place('ordinary-' + i, 'record-' + i));
  const origin = source => ({ source, evidence: storedEvidence({ id: source.ref, ...source.position }).id });
  const uses = [{ questionId: 'read', readback: 'reply', route: 'natural', purpose: 'explain' }];
  const origins = [...trail.map(origin), { ...origin(proof), uses }];
  const selection = (id, direction, sources) => ({ id, probe: { direction, reason: id, distinction: id + '-difference',
    sites: sources.map(({ position, ref }) => ({ ...position, ref, role: ref })), limitations: [] } });
  const first = selection('primary', 'caller', [place('producer', 'create value'), place('receiver', 'consume value')]);
  const over = selection('over-limit', 'alternative', [inside, place('large-target', 'x'.repeat(512))]);
  const good = selection('later', 'input', [inside, place('different-selection', 'filter active')]);
  const resolve = site => originals.get(site.ref)?.source;
  const reads = [];
  const read = (ref, bytes) => {
    reads.push(ref);
    const { source, content } = originals.get(ref);
    return Buffer.byteLength(content) > bytes ? { result: 'limited' } : { result: 'ok', position: source.position, content };
  };
  const batch = observeUseCheckSources({ origins, probes: [first, over, good], read, probeSource: resolve,
    prioritized: true, complement: () => true, budget: { reads: 6, bytes: 128 } });
  assert.deepEqual(reads, ['producer', 'receiver', 'range', 'ordinary-0', 'different-selection', 'ordinary-1']);
  assert.deepEqual(batch.items.filter(row => row.probe?.direction).map(row => row.id), [first.id, good.id]);
  assert.deepEqual(batch.items.find(row => row.id === good.id).after.excerpts.map(row => row.original), ['known input', 'filter active']);
  assert.deepEqual(batch.pendingOrigins, [2, 3, 4, 5]);
  assert.deepEqual(batch.pendingProbes.map(row => row.id), [over.id]);

  const guarded = observeUseCheckSources({ origins: origins.map((row, index) => ({ ...row, uses, feedbackId: 'receipt-' + index })),
    probes: [first, good], read,
    probeSource: resolve, prioritized: true, complement: () => true, budget: { reads: 5, bytes: 128 } });
  assert.deepEqual(guarded.items.filter(row => row.probe?.direction).map(row => row.id), [first.id]);
  assert.deepEqual(guarded.pendingOrigins, [3, 4, 5, 6]);
  assert.deepEqual(guarded.pendingProbes.map(row => row.id), [good.id]);

  reads.length = 0;
  const linked = observeUseCheckSources({ origins: origins.map(row => ({ ...row, uses })), probes: [first, good], read,
    probeSource: resolve, prioritized: true, complement: () => true, budget: { reads: 5, bytes: 128 } });
  assert.deepEqual(linked.items.filter(row => row.probe?.direction).map(row => row.id), [first.id, good.id]);
  assert.deepEqual(reads, ['producer', 'receiver', 'range', 'different-selection', 'ordinary-0']);
  assert.ok(linked.items.some(row => row.position?.path === 'ordinary-0' && row.after?.uses?.length));
  assert.deepEqual(linked.pendingOrigins, [1, 2, 3, 4, 5]);

  const secondLines = ['case allowed', 'selection recorded', 'decision applied'];
  const secondProof = place('second-range', secondLines.join('\n'), 'second-memo', '1-3');
  const supported = secondLines.map((line, index) => place('inside-second-' + index, line,
    'second-memo', [index + 1, index + 1].join('-')));
  const biggerMain = selection('larger-primary', 'caller', [place('first-call', 'take source'), place('first-return', 'return input'),
    place('first-guard', 'check route'), place('first-effect', 'save result')]);
  const needingBoth = selection('covered-after-two-reads', 'input', [inside, ...supported]);
  const multiple = [...trail.map(origin), { ...origin(proof), uses }, { ...origin(secondProof), uses }];
  reads.length = 0;
  const joined = observeUseCheckSources({ origins: multiple, probes: [biggerMain, needingBoth], read,
    probeSource: resolve, prioritized: true, complement: () => true });
  const second = joined.items.find(item => item.id === needingBoth.id);
  assert.deepEqual(second?.after.excerpts.map(row => row.original), ['known input', ...secondLines]);
  assert.deepEqual(reads, ['first-call', 'first-return', 'first-guard', 'first-effect', 'range', 'ordinary-0', 'second-range', 'ordinary-1']);
  assert.deepEqual(joined.pendingOrigins, [2, 3, 4, 5]);
  assert.equal(joined.pendingProbes, undefined);

  const uncertain = place('not-sized', 'x'.repeat(110));
  delete uncertain.bytes;
  const deferred = selection('later-with-more-bytes', 'input', [inside, uncertain]);
  const byteLimited = observeUseCheckSources({ origins, probes: [first, deferred], read, probeSource: resolve,
    prioritized: true, complement: () => true, budget: { reads: 6, bytes: 128 } });
  assert.deepEqual(byteLimited.items.filter(row => row.probe?.direction).map(row => row.id), [first.id]);
  assert.deepEqual(byteLimited.pendingProbes.map(row => row.id), [deferred.id]);
  assert.ok(byteLimited.items.some(row => row.position?.path === 'ordinary-0' && row.support === 'literal'));

  const hidden = place('private-target', 'secret source text');
  const privateGroup = selection('withheld', 'alternative', [inside, hidden]);
  const clipped = place('long-start', 'original '.repeat(90));
  const partial = selection('long-partial', 'input', [clipped, hidden]);
  function withhold(ref, bytes) { return ref === hidden.ref ? { result: 'denied' } : read(ref, bytes); }
  const limited = observeUseCheckSources({ origins: [{ ...origin(proof), uses }], probes: [first, privateGroup], read: withhold,
    probeSource: resolve, prioritized: true, complement: () => true });
  assert.ok(!JSON.stringify(limited).includes('private-target'));
  const visible = limited.items.find(row => row.probe?.reason === 'partial');
  assert.equal(visible?.observation, 'incomplete');
  assert.equal(visible.probe.direction, undefined);
  assert.ok(!limited.pendingProbes);
  const long = observeUseCheckSources({ probes: [partial], read: withhold, probeSource: resolve, prioritized: true }).items[0];
  assert.equal(long.observation, 'incomplete');
  assert.equal(long.after.clipped, true);
  assert.ok(long.after.excerpts[0].original.length < originals.get(clipped.ref).content.length);
  assert.ok(!JSON.stringify(long).includes('private-target'));
});

test('the real fixed-range reader leaves oversized material out of the batch and can resume it', async () => {
  const f = fixtureOf('range-budget');
  const { assemble } = await kit(f, 'api/workspace');
  const { authorCheckFrame } = await kit(f, 'api/use-check-frame');
  const { productionRuntime } = await kit(f, 'api/production-runtime');
  const { checkSourceWindow } = await kit(f, 'api/use-check-sources');
  const files = [
    { path: 'ledger.opaque', body: '甲'.repeat(85_333) },
    { path: 'appendix.opaque', body: '乙'.repeat(3414) },
    { path: 'note.opaque', body: '丙'.repeat(341) },
  ];
  for (const { path, body } of files) writeFileSync(join(f.publicRoot, path), body + '\n');
  const ports = { version: 'v37-range-budget' };
  const api = assemble(f.w, ports);
  const run = (args, input = '') => api(args, typeof input === 'string' ? input : JSON.stringify(input));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
    sources: [{ id: 'records', kind: 'directory', root: f.publicRoot }],
  });
  const { task, next: { item } } = run(['build', '--source', 'records', '--goal-file', '-'], '核对印刷记录');
  const refs = files.map(({ path, body }) => {
    const reply = run(['read', task, '--item', item, '--source', 'records', '--path', path, '--lines', '1-1']);
    assert.equal(reply.content, body);
    assert.ok(reply.evidence);
    return reply.evidence;
  });
  const check = pendingSources => checkSourceWindow(authorCheckFrame(f.w, productionRuntime(f.w, ports), task,
    { scope: 'author_check', original: true }), [], [], [], null, undefined, undefined, { pendingSources });
  const first = check(refs);
  assert.deepEqual(first.rechecked.map(row => row.position.path), ['ledger.opaque', 'note.opaque']);
  assert.deepEqual(first.pendingSources, [refs[1]]);
  assert.ok(first.items.every(row => row.position?.path !== 'appendix.opaque'));
  const resumed = check(first.pendingSources);
  assert.deepEqual(resumed.rechecked.map(row => row.position.path), ['appendix.opaque']);
  assert.deepEqual(resumed.pendingSources, []);
  assert.equal(resumed.items[0].support, 'literal');
});
