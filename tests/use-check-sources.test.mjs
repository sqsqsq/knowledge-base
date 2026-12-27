import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-use-check-sources-'));
after(() => rmSync(base, { recursive: true, force: true }));
const workspace = join(base, 'workspace');
const sourceDir = join(base, 'materials');
mkdirSync(sourceDir);
buildWorkspace(workspace);
const fromKit = path => import(pathToFileURL(join(workspace, 'kit', path)).href);
const { observeUseCheckSources } = await fromKit('app/production/use-check-sources.mjs');
const { productionRuntime } = await fromKit('api/production-runtime.mjs');
const { sourceSnapshot } = await fromKit('ports/source.mjs');
const { storedEvidence } = await fromKit('knowledge/reconstruction/merge.mjs');

writeFileSync(join(sourceDir, 'actions.mjs'), [
  "throw new Error('Fixture source is only read');",
  'export function lodge(priority, box, queue) {',
  '  if (priority) {',
  '    box.flag = "shelf";',
  '    queue.persist(box);',
  '    return "HELD";',
  '  }',
  '  box.flag = "dispatch";',
  '  return "HELD";',
  '}', '',
].join('\n'));
writeFileSync(join(sourceDir, 'receiver.opaque'), 'Local binding\nreceipt.sealed.v2 routes to the receiving desk\n');
writeFileSync(join(sourceDir, 'closed-channel.opaque'), 'Disabled registry: receipt.sealed.v2\n');
writeFileSync(join(sourceDir, 'wide.opaque'), 'a'.repeat(300 * 1024));
writeFileSync(join(sourceDir, 'event-records.jsonl'), [
  '{"eligible":true,"slot":"HELD","optional":null,"beforeState":"ready"}',
  '{"eligible":"true","slot":"HELD"}',
  '{"quantity":9007199254740993}',
  ...Array.from({ length: 20 }, (_, index) => JSON.stringify({ index, eligible: index % 2 === 0 })),
  '',
].join('\n'));

function run(args, input) {
  const command = [join(workspace, 'kb.cmd'), ...args, '--json'].map(part => '"' + part + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
    cwd: base, windowsVerbatimArguments: true, input, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1,
  sources: [{ id: 'materials', kind: 'directory', root: '../materials' }] }));
const task = run(['build', '--source', 'materials', '--goal-file', '-'], 'Find how the receiving desk stores parcels');
const io = productionRuntime(workspace).production;
const history = io.state.histories(task.workspace, task.task)[0];
const [source] = history.task.sources;
const snapshot = sourceSnapshot(source);
const prepared = new Map();

// The fixture uses the real fixed source adapter. Each handle is deliberately scoped
// to a position already sealed for this task and the byte budget belongs to the caller.
function register(path, lines) {
  const { observation, content } = io.sources.read(task.task, source, path, lines);
  const position = { source: source.id, path, snapshot, version: observation.version, lines, digest: observation.digest };
  prepared.set(observation.id, { path, lines, position, bytes: Buffer.byteLength(content) });
  return { ref: observation.id, position, evidence: storedEvidence(observation).id };
}

function originalRead(ref, limit) {
  const row = prepared.get(ref);
  if (!row) return { result: 'denied' };
  if (row.bytes > limit) return { result: 'limited' };
  const { observation, content } = io.sources.read(task.task, source, row.path, row.lines);
  return { result: 'ok', position: { ...row.position, digest: observation.digest }, content };
}

test('a genuinely empty limited lookup uses a fixed literal window, with both hits left as clues', () => {
  const literal = 'receipt.sealed.v2';
  const answer = run(['resume', task.task, '--uses', literal]);
  assert.equal(answer.query.coverage, 'limited');
  assert.deepEqual(answer.query.members, []);
  assert.deepEqual(answer.query.localMatches, []);
  const members = [register('receiver.opaque'), register('closed-channel.opaque')];
  const result = observeUseCheckSources({ window: { members, nextCursor: 'next-fixed-window' }, read: originalRead,
    lookup: { literal: answer.query.uses, coverage: answer.query.coverage,
      members: answer.query.members.length, localMatches: answer.query.localMatches.length } });
  const matches = result.items.filter(item => item.after?.literal === literal);
  assert.deepEqual(matches.map(item => item.position.path), ['receiver.opaque', 'closed-channel.opaque']);
  assert.ok(matches.every(item => item.position.lines === '2-2' || item.position.lines === '1-1'));
  assert.ok(matches.every(item => item.observation === 'present' && item.support === 'literal' &&
    item.basis === 'source' && !item.outcome && item.refs.length === 0));
  assert.deepEqual(result.occurrences, []);
  assert.equal(result.coverage, 'limited');
  assert.equal(result.cursor, 'next-fixed-window');
  const sameLine = observeUseCheckSources({ window: { members: [members[1]] }, read: originalRead,
    lookup: { literal, coverage: 'limited', members: 0, localMatches: 0 } });
  assert.equal(sameLine.items.length, 1);
});

test('a future member can be sampled without a candidate, and a compact unknown count cannot start a literal search', () => {
  const member = register('receiver.opaque');
  const result = observeUseCheckSources({ window: { members: [member], nextCursor: 'next-fixed-window' }, read: originalRead,
    lookup: { literal: 'receipt.sealed.v2', coverage: 'limited', members: undefined, localMatches: 0 } });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].after.original, 'Local binding');
  assert.equal(result.items[0].after.literal, undefined);
  assert.equal(result.items[0].position.lines, '1-1');
  assert.equal(result.cursor, 'next-fixed-window');
});

test('same-return exits retain different actions even when one call is unresolved', () => {
  const inventory = history.task.scan.inventory;
  const facts = history.task.scan.facts;
  const references = history.task.scan.locations.filter(row => row.path === 'actions.mjs' && row.digest)
    .map(row => register(row.path, row.lines));
  const result = observeUseCheckSources({ scan: { inventory, facts, references }, read: originalRead });
  assert.equal(result.items.length, 2);
  assert.ok(result.items.every(row => row.observation === 'different' && row.support === 'computed' && row.after.returns === 'HELD'));
  assert.deepEqual(result.items.map(row => row.after.effects.writes[0].value).sort(), ['dispatch', 'shelf']);
  assert.ok(result.items.some(row => row.after.effects.incomplete));
  assert.equal(new Set(result.items.map(row => row.position.lines)).size, 2);
  const withheld = result.items[0].refs[0];
  const restricted = observeUseCheckSources({ scan: { inventory, facts, references },
    read: (ref, limit) => ref === withheld ? { result: 'denied' } : originalRead(ref, limit) });
  assert.equal(restricted.items.length, 1);
  assert.equal(restricted.items[0].coverage, 'denied');
  assert.equal(restricted.items[0].position, undefined);
  assert.equal(restricted.items[0].after, undefined);

  const deferred = observeUseCheckSources({ scan: { inventory, facts, references },
    budget: { reads: 1, bytes: 4096 }, read: originalRead });
  assert.deepEqual(deferred.items, []);
});

test('single-line originals keep native values and separate multiple uses, unknown roles and non-record excerpts', () => {
  const one = register('event-records.jsonl', '1-1');
  const two = register('event-records.jsonl', '2-2');
  const multi = register('event-records.jsonl', '1-2');
  const unsafe = register('event-records.jsonl', '3-3');
  const { evidence } = one;
  const point = { controls: 'desk', event: 'receipt', stage: 'session', use: 'pick' };
  const binding = { role: 'positive', memberRef: 'rule.one', point };
  const read = [];
  const result = observeUseCheckSources({ origins: [
    { source: one, evidence, binding },
    { source: one, evidence, binding: { ...binding, point: { ...point, use: 'archive' } } },
    { source: two, evidence: two.evidence },
    { source: two, evidence: two.evidence, binding: { ...binding, role: 'background' } },
    { source: two, evidence: two.evidence, binding: { ...binding, role: 'counterexample' } },
    { source: multi, evidence: multi.evidence },
    { source: unsafe, evidence: unsafe.evidence },
    { source: two, evidence },
  ], read(ref, limit) { read.push(ref); return originalRead(ref, limit); } });
  assert.equal(read.filter(ref => ref === one.ref).length, 1);
  assert.equal(result.occurrences.length, 5);
  assert.deepEqual(result.occurrences.map(row => row.role), ['positive', 'positive', 'unknown', 'background', 'counterexample']);
  assert.deepEqual(result.occurrences.slice(0, 2).map(row => row.point.use), ['pick', 'archive']);
  assert.equal(result.occurrences[0].actual.eligible, true);
  assert.equal(result.occurrences[0].actual.optional, null);
  assert.equal(result.occurrences[2].actual.eligible, 'true');
  assert.equal(Object.hasOwn(result.occurrences[2].actual, 'optional'), false);
  assert.ok(result.occurrences.every(row => row.input === undefined));
  assert.ok(result.items.some(row => row.coverage === 'wrong_version'));
});

test('budget exhaustion and a changed snapshot withhold handles, content and a later cursor', () => {
  const member = register('receiver.opaque');
  const other = register('closed-channel.opaque');
  const lookup = { literal: 'receipt.sealed.v2', coverage: 'limited', members: 0, localMatches: 0 };
  let reads = 0;
  const bounded = observeUseCheckSources({ lookup, window: { members: [member, other], nextCursor: 'late' },
    budget: { reads: 1, bytes: 4096 }, read(ref, limit) { reads++; return originalRead(ref, limit); } });
  assert.equal(reads, 1);
  assert.equal(bounded.cursor, undefined);
  assert.ok(bounded.items.every(row => row.observation !== 'unobserved'));

  const noWindowRead = observeUseCheckSources({ window: { members: [member], nextCursor: 'late' },
    budget: { reads: 0, bytes: 4096 }, read: () => assert.fail('This batch cannot read the member') });
  assert.deepEqual(noWindowRead.items, []);
  assert.equal(noWindowRead.cursor, undefined);

  const remaining = observeUseCheckSources({ lookup, window: { members: [{ ...member, bytes: 50_000 }, other] },
    budget: { reads: 2, bytes: 1024 }, read: originalRead });
  assert.ok(remaining.items.some(row => row.position?.path === other.position.path && row.after?.literal === lookup.literal));

  const stale = observeUseCheckSources({ window: { members: [member], nextCursor: 'late' },
    read(ref, limit) { const value = originalRead(ref, limit); return { ...value, position: { ...value.position, snapshot: 'other' } }; } });
  assert.equal(stale.items[0].coverage, 'wrong_version');
  assert.equal(stale.cursor, undefined);
  assert.equal(stale.items[0].position, undefined);
  assert.deepEqual(stale.items[0].refs, []);
});

test('an oversized member in a one-member ordinary window leaves the following page reachable', () => {
  const wide = register('wide.opaque');
  const first = { ...wide, bytes: prepared.get(wide.ref).bytes };
  const next = register('closed-channel.opaque');
  const result = observeUseCheckSources({ window: { members: [first], nextCursor: 'after-large-member' },
    read: () => assert.fail('A member larger than the whole batch should not be fetched') });
  assert.equal(result.cursor, 'after-large-member');
  assert.equal(result.items[0].observation, 'unobserved');
  assert.equal(result.items[0].position, undefined);
  const continued = observeUseCheckSources({ window: { members: [next] }, read: originalRead });
  assert.equal(continued.items[0].position.path, next.position.path);

  const unknownSize = observeUseCheckSources({ window: { members: [next], nextCursor: 'after-adapter-limit' },
    read: () => ({ result: 'limited' }) });
  assert.equal(unknownSize.cursor, 'after-adapter-limit');
});

test('pending origin indices preserve all 20 bindings when a sample and two exits consume reads first', () => {
  const references = history.task.scan.locations.filter(row => row.path === 'actions.mjs' && row.digest)
    .map(row => register(row.path, row.lines));
  const origins = Array.from({ length: 20 }, (_, index) => {
    const line = index + 4;
    const source = register('event-records.jsonl', `${line}-${line}`);
    return { source, evidence: source.evidence };
  });
  const read = [];
  const trackedRead = (ref, limit) => { read.push(ref); return originalRead(ref, limit); };
  const first = observeUseCheckSources({ origins, read: trackedRead,
    window: { members: [register('receiver.opaque')] }, scan: { ...history.task.scan, references } });
  assert.equal(first.occurrences.length, 5);
  assert.deepEqual(first.pendingOrigins, Array.from({ length: 15 }, (_, index) => index + 5));

  const second = observeUseCheckSources({ origins: first.pendingOrigins.map(index => origins[index]), read: trackedRead });
  const third = observeUseCheckSources({ origins: second.pendingOrigins.map(index => origins[first.pendingOrigins[index]]), read: trackedRead });
  assert.deepEqual([first, second, third].flatMap(batch => batch.occurrences.map(row => row.actual.index)),
    Array.from({ length: 20 }, (_, index) => index));
  assert.equal(third.pendingOrigins, undefined);
  assert.ok(origins.every(({ source }) => read.filter(ref => ref === source.ref).length === 1));
  assert.ok([first, second, third].flatMap(batch => batch.items).every(row => row.observation !== 'unobserved'));

  const noOriginRead = observeUseCheckSources({ origins: [origins[0]], budget: { reads: 0, bytes: 4096 }, read: trackedRead });
  assert.deepEqual(noOriginRead.pendingOrigins, [0]);
  assert.deepEqual(noOriginRead.occurrences, []);
  assert.deepEqual(noOriginRead.items, []);

  const sameReference = observeUseCheckSources({ origins: origins.map(() => origins[0]), read: originalRead });
  assert.deepEqual(sameReference.pendingOrigins, [16, 17, 18, 19]);
});

test('terminal oversized or rejected origins never enter the pending list, while remaining bytes defer smaller ones', () => {
  const source = register('event-records.jsonl', '1-1');
  const sample = register('receiver.opaque');
  const deferred = { source: { ...source, bytes: 100 }, evidence: source.evidence };
  const oversized = { source: { ...source, ref: 'size-known', bytes: 300 * 1024 }, evidence: source.evidence };
  const bad = { source: { ...source, ref: 'not-bound' }, evidence: 'not-an-evidence-id' };
  const result = observeUseCheckSources({ origins: [deferred, oversized, bad], window: { members: [sample] },
    budget: { reads: 8, bytes: 120 }, read(ref, limit) {
      assert.equal(ref, sample.ref);
      return originalRead(ref, limit);
    } });
  assert.deepEqual(result.pendingOrigins, [0]);
  assert.equal(result.occurrences.length, 0);
  assert.equal(result.items.find(row => row.coverage === 'wrong_version').position, undefined);

  const unbound = observeUseCheckSources({ origins: [{ source: { ...source, ref: 'not-bound' }, evidence: source.evidence }],
    read: originalRead });
  assert.equal(unbound.pendingOrigins, undefined);
  assert.equal(unbound.items[0].coverage, 'denied');
  assert.equal(unbound.items[0].position, undefined);

  const origin = { source, evidence: source.evidence };
  const adapterLimit = (ref, limit) => ref === source.ref ? { result: 'limited' } : originalRead(ref, limit);
  const first = observeUseCheckSources({ origins: [origin], window: { members: [sample] },
    budget: { reads: 2, bytes: 120 }, read: adapterLimit });
  assert.deepEqual(first.pendingOrigins, [0]);
  assert.ok(first.items.every(row => row.observation !== 'unobserved'));
  const again = observeUseCheckSources({ origins: [origin], budget: { reads: 2, bytes: 120 }, read: adapterLimit });
  assert.equal(again.pendingOrigins, undefined);
  assert.equal(again.items[0].observation, 'unobserved');
});
