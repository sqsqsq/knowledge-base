import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { author } from './fixtures/v32/workspace.mjs';

const staging = mkdtempSync(join(tmpdir(), 'kb-v35-runtime-'));
after(() => rmSync(staging, { recursive: true, force: true }));
let zip;
function setup(name) {
  const fixture = createTrial(join(staging, name), zip ??= packageWorkspace(staging));
  const kit = name => import(pathToFileURL(join(fixture.w, 'kit', name + '.mjs')).href);
  return { ...fixture, kit };
}

const path = 'round.mjs';
const branch = "zone.destination = 'lab'";
const otherBranch = "zone.destination = 'shed'";
const routing = [
  'export function markRound(urgent, zone) {',
  '  if (urgent) {',
  '    ' + branch + ';',
  '  } else {',
  '    ' + otherBranch + ';',
  '  }',
  "  return 'LOGGED';",
  '}', '',
].join('\n');

function details(run, command, check) {
  const items = [];
  let cursor;
  do {
    const { review } = run([...command, '--section', '/items', '--page-size', '20',
      ...(cursor ? ['--cursor', cursor] : []), '--request-file', '-'], { at: check.at });
    items.push(...review.records.map(row => row.value));
    cursor = review.nextCursor;
  } while (cursor);
  return items;
}

function available(run, command, check) {
  const items = new Map(check.items?.map(item => [item.id, item]));
  for (const action of check.next ?? []) for (const entry of action.locate ?? []) {
    const { review } = run([...command, '--section', entry.section, '--cursor', entry.cursor, '--request-file', '-'], { at: check.at });
    const item = Object.fromEntries(review.records.map(record => [record.key, record.value]));
    assert.equal(item.id, entry.id);
    items.set(item.id, item);
  }
  return [...items.values()];
}

test('ordinary write shows the fixed branch contrast before the registered evidence queue finishes', async t => {
  for (const extra of [0, 9, 18]) await t.test(String(extra), async () => {
    const f = setup('registered-' + extra);
    const { assemble } = await f.kit('api/workspace');
    const { storedEvidence } = await f.kit('knowledge/merge');
    const w = assemble(f.w, { version: 'v35-runtime-fixture' });
    const run = (args, body = '') => w(args, typeof body === 'string' ? body : JSON.stringify(body));
    const name = '温室巡检记录';
    const handbook = '温室巡检记录由值班员保管。';
    writeFileSync(join(f.publicRoot, 'office.txt'), handbook + '\n');
    writeFileSync(join(f.publicRoot, 'other.txt'), Array.from({ length: 18 }, (_, index) =>
      '第' + (index + 1) + '架育苗槽按日记录温度。').join('\n') + '\n');
    writeFileSync(join(f.publicRoot, 'machines.mjs'), Array.from({ length: 30 }, (_, index) => [
      'function service' + index + '(running, motor) {',
      "  if (running) { motor.operation = 'spin'; }",
      "  else { motor.operation = 'rest'; }",
      "  return 'DONE';",
      '}', '',
    ].join('\n')).join('\n'));
    writeFileSync(join(f.publicRoot, path), routing);
    run(['init', '--config-file', '-', '--apply'], { format: 1,
      knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
      sources: [{ id: 'garden', kind: 'directory', root: f.publicRoot }],
      authoring: { identity: { strategy: 'anchored-local/1', namespace: 'garden', period: 'initial' } } });
    const built = run(['build', '--source', 'garden', '--goal-file', '-'], '说明' + name);
    const item = built.next?.item;
    assert.ok(item);
    function read(file, lines) {
      const result = run(['read', built.task, '--item', item, '--source', 'garden', '--path', file, '--lines', lines]);
      assert.equal(result.result, 'ok');
      return result;
    }
    const guide = read('office.txt', '1-1');
    const extras = Array.from({ length: extra }, (_, index) => read('other.txt', (index + 1) + '-' + (index + 1)));
    const entry = read(path, '1-3');
    for (const clue of entry.current.probes ?? []) for (const site of clue.probe.sites) {
      assert.equal(site.path, path);
      assert.ok(site.lines && Number(site.lines.split('-').at(-1)) <= 3);
    }

    const editor = author(run, built.task);
    const saved = editor.write(editor.form('first', [
      ['round', 'object', { item, name, type: 'Capability', anchor: name, basis: guide.evidence }],
      ['record', 'claim', { item, target: '@round', kind: 'observation', text: handbook, basis: guide.evidence }],
    ]));
    assert.equal(saved.items.find(row => row.id === 'record')?.status, 'saved');
    assert.equal(saved.useCheck.subject, 'candidate');
    const command = ['try-read', built.task, '--check'];
    let summary = saved.useCheck;
    const first = available(run, command, summary);
    const contrast = first.find(item => item.probe?.sites.some(site => site.path === path) &&
      [branch, otherBranch].every(text => item.after?.excerpts?.some(excerpt => excerpt.original.includes(text))));
    assert.ok(contrast, JSON.stringify(first).slice(0, 4500));
    assert.ok(summary.next.some(action => action.items.includes(contrast.id)));
    assert.ok(first.some(item => item.after?.route === 'natural' && item.after.fragments?.some(fragment => fragment.text === handbook)));
    if (extra > 8) assert.ok(summary.nextCursor);

    const cursors = new Set();
    while (summary.nextCursor) {
      assert.ok(!cursors.has(summary.nextCursor));
      cursors.add(summary.nextCursor);
      const request = { requestId: 'continue-' + summary.nextCursor, at: summary.at, cursor: summary.nextCursor };
      const response = run([...command, '--request-file', '-'], request);
      assert.equal(response.result, 'ok');
      assert.equal(response.useCheck.at, saved.useCheck.at);
      assert.deepEqual(run([...command, '--request-file', '-'], request).useCheck, response.useCheck);
      summary = response.useCheck;
    }
    assert.equal(summary.counts.remaining, 0);
    const resolved = new Set(details(run, command, summary).filter(item => item.kind === 'source' && !item.probe)
      .flatMap(item => item.refs));
    for (const row of [guide, ...extras, entry]) {
      assert.ok(resolved.has(storedEvidence({ id: row.evidence, ...row.verified }).id), row.evidence);
    }
    if (extra === 0) {
      const former = details(run, command, summary);
      const retained = former.find(item => item.id === contrast.id);
      const formerProbes = new Set(former.filter(item => item.probe).map(item => item.id));
      for (const requestId of ['new-question', 'another-question']) {
        const next = run([...command, '--request-file', '-'], { at: summary.at, requestId,
          questions: [{ id: requestId, question: '说明 ' + requestId, role: '审阅员', purpose: 'explain' }] }).useCheck;
        assert.notEqual(next.at, summary.at);
        assert.deepEqual(details(run, command, next).find(item => item.id === contrast.id), retained);
        if (requestId === 'new-question') {
          const proposed = new Set(next.next.flatMap(action => action.items));
          assert.ok(available(run, command, next).some(item => proposed.has(item.id) && !formerProbes.has(item.id) &&
            item.observation === 'present' && item.probe?.sites.length > 1));
        }
        summary = next;
      }
    }
    if (extra === 9) {
      const request = { at: summary.at, requestId: 'replay-before-edit' };
      const recorded = run([...command, '--request-file', '-'], request).useCheck;
      assert.equal(recorded.at, summary.at);
      writeFileSync(join(f.publicRoot, path), routing.replace(branch, "zone.destination = 'annex'"));
      const stale = error => error.result === 'stale_input' && !String(error).includes(path);
      assert.throws(() => run([...command, '--request-file', '-'], request), stale);
      assert.throws(() => details(run, command, recorded), stale);
      const reopened = run(command).useCheck;
      assert.notEqual(reopened.at, recorded.at);
      assert.ok(!JSON.stringify(available(run, command, reopened)).includes(branch));
    }
  });
});

test('withdrawn feedback can reopen when it alone located a pending readback reference', async () => {
  const f = setup('withdrawn');
  const { assemble } = await f.kit('api/workspace');
  const { productionRuntime } = await f.kit('api/production-runtime');
  const { renderRecord } = await f.kit('knowledge/format');
  const { evidence } = await f.kit('knowledge/reconstruction/evidence');
  const { storedEvidence } = await f.kit('knowledge/merge');
  const { sourceSnapshot } = await f.kit('ports/source');
  const { digest } = await f.kit('shared/values');
  const name = '鸽舍巡检核验簿';
  const location = 'ledger.opaque';
  const sourceId = 'aviary';
  const text = Array.from({ length: 9 }, (_, index) => JSON.stringify({ slot: index + 1 }));
  const original = text.join('\n') + '\n';
  const version = digest(original);
  writeFileSync(join(f.publicRoot, location), original);
  const originals = text.map((line, index) => evidence('formal-ledger-fixture', sourceId, location,
    `${index + 1}-${index + 1}`, version, line));
  const proofs = originals.map(storedEvidence);
  const record = { id: 'cap.ledger', type: 'Capability', name, evidence: proofs.map(row => row.id),
    fields: [{ id: 'recorded', name: '登记', value: '逐格核对', kind: 'observation', scope: '巡检',
      text: '值班人员逐格核对巡检编号。', evidence: proofs.map(row => row.id) }] };
  mkdirSync(join(f.k, 'kb'));
  for (const page of [record, ...proofs]) writeFileSync(join(f.k, 'kb', page.id + '.md'), renderRecord(page));
  f.git('add', '--', 'kb');
  f.git('commit', '-qm', 'Synthetic ledger evidence');

  let feedback = [];
  const ports = { version: 'v35-runtime-withdrawal', useFeedback: { version: 'local-ledger',
    read({ refs }) { return { items: refs ? feedback.filter(row => refs.includes(row.id)) : feedback, coverage: 'complete' }; } } };
  const sdk = assemble(f.w, ports);
  const run = (args, body = '') => sdk(args, typeof body === 'string' ? body : JSON.stringify(body));
  run(['init', '--config-file', '-', '--apply'], { format: 1,
    knowledge: { id: 'shared', root: f.k, ref: 'refs/heads/main' },
    sources: [{ id: sourceId, kind: 'directory', root: f.publicRoot }] });
  const started = run(['build', '--source', sourceId, '--goal-file', '-'], '说明' + name);
  const { task, next: { item } } = started;
  const [history] = productionRuntime(f.w, ports).production.state.histories(started.workspace, task, undefined, true);
  const snapshot = sourceSnapshot(history.task.sources[0]);
  feedback = originals.map((original, index) => {
    const { id: sourceRef, ...position } = evidence(task, sourceId, location, original.lines, version, text[index]);
    return { id: 'ledger-use-' + index, item, origin: { sourceRef, position: { ...position, snapshot },
      evidence: proofs[index].id, memberRef: 'cap.ledger/recorded', role: 'positive', fields: {},
      point: { controls: 'cap.ledger', use: 'use.inspection', event: '核对', stage: '登记' } } };
  });
  const check = ['try-read', task, '--check'];
  const first = run(check).useCheck;
  assert.ok(first.nextCursor);
  const db = new DatabaseSync(join(f.w, '.kb', 'tasks.sqlite'), { readOnly: true });
  const saved = JSON.parse(db.prepare("SELECT data FROM trial_records WHERE task=? AND kind='check' ORDER BY rowid DESC LIMIT 1")
    .get(task).data).entry;
  db.close();
  const withdrawn = feedback.at(-1);
  assert.ok(saved.run.feedback.pending.some(row => row.id === withdrawn.id));
  assert.ok(saved.run.pendingSources.some(row => (typeof row === 'string' ? row : row.ref).endsWith(withdrawn.origin.evidence)));

  feedback = feedback.slice(0, -1);
  assert.throws(() => run([...check, '--request-file', '-'],
    { at: first.at, cursor: first.nextCursor, requestId: 'withdrawn-cursor' }), { result: 'out_of_scope' });
  const restarted = run(check).useCheck;
  assert.notEqual(restarted.at, first.at);
  let summary = restarted;
  const cursors = new Set();
  while (summary.nextCursor) {
    assert.ok(!cursors.has(summary.nextCursor));
    cursors.add(summary.nextCursor);
    summary = run(check).useCheck;
  }
  const items = details(run, check, summary);
  assert.deepEqual(new Set(items.flatMap(item => item.after?.feedbackId ?? [])), new Set(feedback.map(row => row.id)));
  assert.ok(items.some(item => item.id === 'feedback-scope' && item.refs.length === 0));
  assert.ok(!JSON.stringify(items).includes(withdrawn.id));
  assert.deepEqual(run(check).useCheck, summary);
});

test('one verified group can read first while the next probe and all selected evidence can finish', async () => {
  const f = setup('bounded');
  const { observeUseCheckSources } = await f.kit('app/production/use-check-sources');
  const { digest } = await f.kit('shared/values');
  const { storedEvidence } = await f.kit('knowledge/reconstruction/merge');
  const storage = new Map();
  function handle(ref, content = ref, bytes) {
    const position = { source: 'synthetic', path: ref + '.txt', snapshot: 'fixed', version: 'fixed',
      lines: '1-1', digest: digest(content) };
    const source = { ref, position, bytes };
    storage.set(ref, { source, content });
    return source;
  }
  function probe(id, direction, sources) {
    const sites = sources.map(({ position, ref }) => ({ ...position, ref, role: 'site-' + ref }));
    return { id, probe: { direction, reason: id, distinction: 'distinction-' + id, sites, limitations: [] } };
  }
  const reads = [];
  function read(ref) {
    reads.push(ref);
    const row = storage.get(ref);
    return { result: 'ok', position: row.source.position, content: row.content };
  }
  const resolve = site => storage.get(site.ref)?.source;
  const all = Array.from({ length: 8 }, (_, i) => handle('observed-' + i));
  const origins = all.map(source => ({ source, evidence: storedEvidence({ id: source.ref, ...source.position }).id }));
  const primary = probe('effect', 'effect', [handle('call'), handle('return'), handle('guard'), handle('use')]);
  const second = probe('caller', 'caller', [handle('producer'), handle('consumer')]);
  const first = observeUseCheckSources({ origins, probes: [primary, second], probeSource: resolve, read, prioritized: true });
  assert.deepEqual(reads, ['call', 'return', 'guard', 'use', ...all.slice(0, 4).map(source => source.ref)]);
  assert.equal(first.items[0].probe.direction, 'effect');
  assert.deepEqual(first.pendingOrigins, [4, 5, 6, 7]);
  assert.deepEqual(first.pendingProbes.map(row => row.id), [second.id]);
  reads.length = 0;
  const next = observeUseCheckSources({ origins: first.pendingOrigins.map(index => origins[index]), probes: first.pendingProbes,
    probeSource: resolve, read, prioritized: true });
  assert.deepEqual(reads, ['producer', 'consumer', ...all.slice(4).map(source => source.ref)]);
  assert.equal(next.items[0].probe.direction, 'caller');
  assert.equal(next.pendingOrigins, undefined);
  assert.equal(next.pendingProbes, undefined);

  const hidden = handle('hidden');
  const revoked = probe('hidden-target', 'alternative', [all[0], hidden]);
  const partial = observeUseCheckSources({ probes: [revoked], probeSource: resolve, prioritized: true,
    read: ref => ref === hidden.ref ? { result: 'denied' } : read(ref) });
  assert.ok(!JSON.stringify(partial).includes('hidden'));
  assert.equal(partial.items[0].probe.direction, undefined);
  assert.deepEqual(partial.items[0].probe.sites.map(site => site.role), ['原件']);

  const wide = handle('wide', 'w'.repeat(150), 150);
  const wider = handle('wider', 'x'.repeat(150), 150);
  const oversized = observeUseCheckSources({ probes: [probe('too-wide', 'input', [wide, wider])], probeSource: resolve,
    budget: { reads: 8, bytes: 256 }, read, prioritized: true });
  assert.equal(oversized.pendingProbes, undefined);
  assert.equal(oversized.items[0].observation, 'incomplete');
  assert.equal(oversized.items[0].probe.direction, undefined);
});
