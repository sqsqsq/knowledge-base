import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kb-v35-view-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const archive = packageWorkspace(temp);
const fixture = createTrial(join(temp, 'large-receipt'), archive);
const kit = path => import(pathToFileURL(join(fixture.w, 'kit', path)).href);

function visibleNearResult(receipt, fields, minBytes) {
  const json = JSON.stringify(receipt);
  const offset = json.indexOf('"useCheck":');
  assert.ok(Buffer.byteLength(json) >= minBytes, 'the test must exercise a large response');
  assert.ok(offset > -1 && Buffer.byteLength(json.slice(0, offset)) < 1024, 'check should be near the start of the receipt');
  const keys = Object.keys(receipt);
  for (const field of ['workspace', 'task', 'result', ...fields]) {
    assert.ok(keys.includes(field) && keys.indexOf(field) < keys.indexOf('useCheck'), field);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(receipt.useCheck)) <= 32 * 1024);
}

test('long CLI and SDK results keep their receipt, check and authorized action together', async t => {
  const suggestions = process.env.KB_USE_CHECK_SUGGESTIONS;
  t.after(() => {
    if (suggestions === undefined) delete process.env.KB_USE_CHECK_SUGGESTIONS;
    else process.env.KB_USE_CHECK_SUGGESTIONS = suggestions;
  });
  process.env.KB_USE_CHECK_SUGGESTIONS = '1';
  const subject = '冷链签收';
  const claim = `${subject}时按已启用的记录组排队。`;
  const clauses = [claim, ...Array.from({ length: 10 }, (_, i) =>
    `记录第${i + 1}批，状态为归档时可核对冷链签收当班记录。`.repeat(100))];
  const guide = ['# ' + subject, ...clauses].join('\n');
  const entry = [
    'import { chooseGroup } from "./groups.mjs";',
    'export function acceptShipment(record, stages) {',
    '  const group = chooseGroup(stages);',
    '  if (!group) return "pause";',
    '  if (record.urgent) group.queue.priority.push(record);',
    '  else group.queue.standard.push(record);',
    '  return "accepted";',
    '}',
  ].join('\n');
  const groups = 'export function chooseGroup(stages) {\n  return stages.find(stage => stage.enabled && stage.temperature >= 4);\n}\n';
  const sources = { 'guide.md': guide, 'entry.mjs': entry, 'groups.mjs': groups };
  for (const [path, source] of Object.entries(sources)) writeFileSync(join(fixture.publicRoot, path), source);
  const { run } = fixture;
  assert.equal(run(['init', '--config-file', '-', '--apply'], {
    format: 1, sources: [{ id: 'desk', kind: 'directory', root: fixture.publicRoot }],
    knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'view-fixture', period: 'initial' } },
  }).result, 'applied');
  const built = run(['build', '--source', 'desk', '--goal-file', '-'], '说明冷链签收的办理结果');
  visibleNearResult(built, ['version'], 64 * 1024);
  const { task, next: { item } } = built;
  const reading = ['read', task, '--item', item, '--source', 'desk', '--path'];
  const scoped = run([...reading, 'entry.mjs', '--lines', '3-6']);
  assert.ok(scoped.useCheck.items.some(row => row.probe));
  assert.ok(scoped.useCheck.items.flatMap(row => row.probe?.sites ?? []).every(site => site.path === 'entry.mjs'));
  const independent = run([...reading, 'entry.mjs', '--lines', '3-6', '--independent']);
  assert.equal(independent.useCheck, undefined);
  assert.equal(independent.content, scoped.content);
  const read = run([...reading, 'guide.md']);
  visibleNearResult(read, ['revision', 'version'], 64 * 1024);
  assert.equal(read.content.trimEnd(), guide);

  const { writeRevision } = run(['review', task, '--summary']);
  const args = ['write', task, '--request-file', '-'];
  const basis = [read.evidence];
  const request = { request: 'save', at: writeRevision, mode: 'apply', intents: [
    { id: 'cap', op: 'object', item, group: 'one', name: subject, type: 'Capability', anchor: subject, basis },
    ...clauses.map((text, index) => ({ id: 'clause-' + index, op: 'claim', item, group: 'one', target: '@cap',
      text, kind: 'observation', basis })),
  ] };
  const write = run(args, request);
  assert.equal(write.result, 'saved');
  visibleNearResult(write, ['request', 'revision'], 128 * 1024);
  assert.ok(write.useCheck.items.some(row => row.after?.route === 'natural'));
  assert.ok(write.items.every(row => row.status === 'saved'));

  function verifyLocations(receipt, selection) {
    const check = receipt.useCheck;
    let probes = 0;
    for (const action of check.next.filter(row => row.kind === 'agent')) for (const id of action.items) {
      const locate = action.locate?.find(row => row.id === id);
      let target = check.items.find(row => row.id === id);
      if (locate) {
        const { review } = run(['try-read', task, '--check', '--section', locate.section, '--cursor', locate.cursor,
          '--request-file', '-'], { at: check.at, ...selection });
        target = Object.fromEntries(review.records.map(row => [row.key, row.value]));
      }
      assert.equal(target?.id, id);
      if (!target.probe || !target.after?.excerpts) continue;
      assert.equal(target.after.excerpts.length, target.probe.sites.length);
      for (const [index, site] of target.probe.sites.entries()) {
        const [first, last] = site.lines.split('-').map(Number);
        const source = sources[site.path].split('\n').slice(first - 1, last).join('\n');
        assert.equal(target.after.excerpts[index].role, site.role);
        assert.equal(target.after.excerpts[index].original.trimEnd(), source.trimEnd());
      }
      probes++;
    }
    assert.ok(probes, 'a source action should reach its original');
  }
  verifyLocations(write);
  const recovered = run(['write', task, '--recover', request.request]);
  assert.deepEqual(recovered.items, write.items);
  assert.deepEqual(recovered.changes, write.changes);
  const short = run(['write', task, '--recover', request.request, '--summary']);
  assert.equal(short.writeDetails.mode, 'summary');
  assert.equal(short.itemCounts.saved, write.items.length);

  const prepare = run(['prepare', task]);
  assert.equal(prepare.result, 'prepared');
  visibleNearResult(prepare, ['key', 'base'], 128 * 1024);
  verifyLocations(prepare, { subject: { kind: 'prepared', key: prepare.key } });

  const db = new DatabaseSync(join(fixture.w, '.kb', 'tasks.sqlite'), { readOnly: true });
  t.after(() => db.close());
  const checks = () => db.prepare("SELECT count(*) AS n FROM trial_records WHERE task=? AND kind='check'").get(task).n;
  const stored = checks();
  const status = run(['status', task]);
  visibleNearResult(status, ['version'], 128 * 1024);
  const { assemble } = await kit('api/workspace.mjs');
  const sdkStatus = assemble(fixture.w, { version: 'view-fixture' })(['status', task]);
  visibleNearResult(sdkStatus, ['version'], 128 * 1024);

  const managed = await fixture.managed({ conventionWorkspaceV: 1, grant(_pin, operation) {
    if (operation === 'investigate') return { actor: 'desk-investigator', scope: 'current-step' };
  } });
  const managedStatus = await managed.run(['status', task]);
  visibleNearResult(managedStatus, ['version'], 128 * 1024);
  assert.equal(managedStatus.useCheck.coverage, 'denied');
  assert.equal(managedStatus.useCheck.items, undefined);
  assert.equal(managedStatus.useCheck.next, undefined);
  assert.equal(managedStatus.useCheck.nextCursor, undefined);

  process.env.KB_USE_CHECK_SUGGESTIONS = '0';
  const quiet = run(['status', task]).useCheck;
  assert.deepEqual(quiet.items, status.useCheck.items);
  assert.equal(quiet.nextCursor, status.useCheck.nextCursor);
  assert.ok(quiet.next.every(row => row.kind !== 'agent' && row.kind !== 'question'));
  assert.equal(checks(), stored, 'status remains read-only through all three entry points');
});

test('a shortened probe keeps a matching locator and final clipping leaves no dangling actions', async () => {
  const { advanceUseCheck, presentUseCheck, useCheckPage } = await kit('app/production/use-check.mjs');
  const binding = { workspace: 'W', task: 'task', scope: 'authority', subject: { kind: 'candidate' }, revision: 'view' };
  const sites = [
    { source: 'desk', snapshot: 'fixed', path: 'entry.mjs', lines: '3-4', role: '使用点' },
    { source: 'desk', snapshot: 'fixed', path: 'groups.mjs', lines: '2-4', role: '产生值' },
  ];
  const example = { id: 'choice', kind: 'source', basis: 'source', observation: 'present', support: 'computed',
    summary: '分组决定能否继续', refs: [], position: sites[0],
    probe: { direction: 'input', reason: '选值', distinction: '区分可选组与仅启用的组', sites,
      limitations: ['静态候选', '已核原件', '实际装配待核'] },
    after: { excerpts: [
      { role: sites[0].role, original: 'const group = chooseGroup(stages);\nif (!group) return "pause";' },
      { role: sites[1].role, original: 'return stages.find(stage => stage.enabled);' },
    ] },
  };
  const run = advanceUseCheck({ binding, at: 'observed', input: 'fixed', remaining: 1, sourceCursor: 'continue',
    coverage: 'limited', items: [example], actions: [{ id: example.id, kind: 'agent', reason: example.probe.distinction }],
    capabilities: ['agent', 'read'] });
  assert.equal(run.summary.items[0].probe.direction, 'input');
  assert.equal(run.summary.items[0].probe.limitations.length, 2);
  const options = run.summary.next.find(row => row.kind === 'agent').locate[0];
  const { review } = useCheckPage(binding, run, options);
  const detail = Object.fromEntries(review.records.map(row => [row.key, row.value]));
  assert.equal(detail.id, options.id);
  assert.deepEqual(detail.probe, example.probe);
  assert.deepEqual(detail.after, example.after);

  const dropped = { ...example, id: 'overflow', after: { text: '原件'.repeat(7000) } };
  const projected = presentUseCheck({ ...run.summary,
    items: [...run.summary.items, dropped],
    next: run.summary.next.map(action => action.kind === 'agent' ? { ...action, items: [...action.items, dropped.id] } : action),
  }, true);
  assert.ok(Buffer.byteLength(JSON.stringify(projected)) <= 32 * 1024);
  assert.ok(projected.next.find(action => action.kind === 'agent').locate.some(row => row.id === example.id));
  assert.ok(projected.next.flatMap(action => action.items).every(id => id === example.id));
  assert.equal(projected.nextCursor, run.summary.nextCursor);
  const quiet = presentUseCheck(run.summary, false);
  assert.deepEqual(quiet.items, run.summary.items);
  assert.deepEqual(quiet.next.map(action => action.kind), ['read']);
  assert.equal(quiet.nextCursor, run.summary.nextCursor);
});

test('a limited task lookup shows literal hits before samples and gives a usable read action', () => {
  const original = createTrial(join(temp, 'literal-lookup'), archive);
  const { run } = original;
  const literal = 'receipt.sealed.v2';
  const common = 'archive.feed.v1';
  const files = {
    'a.opaque': `Local binding\n${literal} A\n${common}`,
    'b.opaque': `${literal} B\n${common}`,
    ...Object.fromEntries(['c', 'd', 'e', 'f', 'g'].map(letter => [letter + '.opaque', common])),
  };
  const originals = join(original.publicRoot, 'opaque');
  mkdirSync(originals);
  for (const [path, content] of Object.entries(files)) writeFileSync(join(originals, path), content + '\n');
  assert.equal(run(['init', '--config-file', '-', '--apply'], {
    format: 1, sources: [{ id: 'material', kind: 'directory', root: originals }],
  }).result, 'applied');
  const task = run(['build', '--source', 'material', '--goal-file', '-'], 'Explain archived receipts');
  const query = uses => run(['resume', task.task, '--uses', uses]);
  const answer = query(literal);
  assert.equal(answer.query.coverage, 'limited');
  assert.deepEqual(answer.query.members, []);
  assert.deepEqual(answer.query.localMatches, []);
  const check = answer.useCheck;
  assert.deepEqual(check.items.filter(row => row.after?.literal === literal).map(row =>
    [row.position.path, row.position.lines]).sort(), [['a.opaque', '2-2'], ['b.opaque', '1-1']]);
  assert.equal(check.items[0].after.literal, literal);
  assert.equal(check.next[0].kind, 'read');
  assert.equal(check.next[0].items[0], check.items[0].id);
  const { source, path, lines, version, digest } = check.items[0].position;
  assert.ok(task.next?.item);
  const raw = run(['read', task.task, '--item', task.next.item, '--source', source, '--path', path, '--lines', lines]);
  assert.ok(raw.content.includes(literal));
  assert.equal(raw.version, version);
  assert.equal(raw.digest, digest);
  assert.equal(check.at, undefined);
  assert.equal(check.next[0].locate, undefined);
  assert.equal(check.nextCursor, undefined);
  assert.equal(check.more, false);

  const bound = query(common).useCheck;
  assert.equal(bound.items.length, 6);
  assert.ok(bound.items.every(row => row.after?.literal === common));
  assert.ok(bound.counts.observed > bound.items.length);
  assert.equal(bound.more, true);
  assert.equal(bound.nextCursor, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(bound.items)) <= 24 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(bound)) <= 32 * 1024);
});
