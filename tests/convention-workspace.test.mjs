import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-convention-workspace-'));
after(() => rmSync(base, { recursive: true, force: true }));
const archive = packageWorkspace(base);
const worker = fileURLToPath(new URL('./fixtures/convention-workspace.mjs', import.meta.url));

function installation(name, inputs, profile = {}) {
  const root = join(base, name, 'workspace');
  const source = join(base, name, 'source');
  function unpack(path) {
    mkdirSync(path, { recursive: true });
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', path]);
  }
  unpack(root);
  mkdirSync(source);
  for (const [path, body] of Object.entries(inputs)) writeFileSync(join(source, path), body);
  function call(details, changes) {
    const response = spawnSync(process.execPath, [worker], { cwd: base, encoding: 'utf8', timeout: 60_000,
      input: JSON.stringify({ root, ...details, profile: { ...profile, ...changes } }) });
    assert.ifError(response.error);
    assert.equal(response.status, 0, response.stderr);
    return JSON.parse(response.stdout);
  }
  const work = (args, input = '', changes) => call({ args: [args, input] }, changes);
  const conventions = (operation, parameters, changes) => call({ operation, parameters }, changes);
  const cli = (request, code = 0, workspace = root) => {
    const response = spawnSync(process.execPath, [join(workspace, 'kit', 'cli', 'kb-conventions.mjs')], {
      cwd: base, encoding: 'utf8', input: JSON.stringify({ conventionWorkspaceV: 1, ...request }),
    });
    assert.ifError(response.error);
    assert.equal(response.status, code, response.stderr + response.stdout);
    return JSON.parse(response.stdout);
  };
  function migrate(identity) {
    const next = join(base, name, 'next');
    unpack(next);
    const answer = spawnSync(process.execPath, [join(next, 'kit', 'cli', 'kb.mjs'), next, 'migrate',
      '--from', root, '--workspace-id', identity, '--apply', '--stopped'], { cwd: base, encoding: 'utf8' });
    assert.ifError(answer.error);
    assert.equal(answer.status, 0, answer.stdout + answer.stderr);
    assert.equal(JSON.parse(answer.stdout).result, 'migrated');
    return next;
  }
  const registration = profile.managed ? { id: 'catalog', kind: 'managed' } : { id: 'catalog', kind: 'directory', root: '../source' };
  assert.equal(work(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources: [registration] })).result.result, 'applied');
  return { source, work, conventions, cli, migrate };
}

function rule(output, operation, scope = [{}]) {
  return { conventionV: 1, identity: { family: 'synthetic', role: 'dispatch', output }, scope, operation };
}
function proposal(rule, evidence) {
  return { kind: 'rule', input: { conventionV: 1, question: 'Which key was declared?', before: null, rule,
    premises: ['same pinned wrapper'], expected: 'preserve each part in order', limits: ['static investigation'],
    preserved: ['early exits'], counterexamples: ['cross the target and action'], evidence, recheck: ['other registrations'] } };
}

test('a fixed workspace supplies native, managed, read and discovery evidence to replayed proposals and D', () => {
  const { work, conventions } = installation('bound', {}, { managed: true, local: true });
  const task = work(['build', '--source', 'catalog', '--goal-file', '-'], 'Check registered routes').result;
  const item = task.items.find(row => row.investigation?.kind === 'observation').item;
  const selection = { task: task.task, item };
  const rawPass = ['resume', task.task, '--item', item, '--independent'];
  const first = work(rawPass).result;
  assert.equal(first.localObservations, undefined);
  assert.equal(first.inventory, undefined);
  const original = work(['read', task.task, '--item', item, '--source', 'catalog', '--path', 'feed.flow',
    '--lines', '1-1', '--independent']).result;
  const { at, fact } = task.localObservations[0];
  const body = { workspace: task.workspace, task: task.task, item, input: original.input, revision: original.revision,
    localObservations: { observationV: 1, observations: [{ at, fact }] } };
  assert.equal(work(['submit', task.task, '--item', item, '--file', '-'], JSON.stringify(body)).result.revision, 1);

  const { result: catalog } = conventions('catalog', [selection]);
  const managed = catalog.sites.find(row => row.route === 'managed' && row.local.fact.kind === 'registration');
  const wholeTask = conventions('catalog', [{ task: task.task }]).result;
  const native = wholeTask.sites.find(row => row.route === 'native');
  assert.ok(native);
  const fromRead = catalog.sites.find(row => row.route === 'read' && row.local.fact.kind === 'registration');
  const discovery = catalog.sites.find(row => row.route === 'discovery');
  const refs = [managed, fromRead, discovery].map(row => ({ purpose: 'support', reference: row.evidence }));
  const input = proposal(rule('declared-key', { op: 'copy', input: { from: 'field', name: 'declarationKey' } }), refs);
  selection.site = managed.id;
  const prepared = conventions('prepare', [selection, catalog.pin, input]).result;
  assert.equal(prepared.status, 'local');
  assert.equal(conventions('prepare', [selection, catalog.pin, input]).result.revision, prepared.revision);
  assert.equal(conventions('prepare', [selection, { ...catalog.pin, revision: 0 }, input]).error, 'stale_input');
  const reviewed = conventions('review', [prepared.revision]).result;
  assert.equal(reviewed.basis.origins.length, 1);
  assert.ok(reviewed.basis.trace.some(row => row.route === 'read'));
  const before = work(['review', task.task, '--summary']).result;
  const trial = conventions('trial', [prepared.revision]).result;
  // The separately checked material resolves exactly the original ordered declaration.
  assert.deepEqual(trial.candidate.groups[0].value, original.content.split(' '));
  assert.equal(trial.baseline.status, 'unsupported');
  assert.deepEqual(conventions('receipt', ['trial', trial.revision]).result, trial);
  const other = conventions('trial', [prepared.revision, { item: wholeTask.pin.item, site: native.id,
    expected: wholeTask.pin }]).result;
  assert.equal(other.candidate.groups[0].state, 'needs_more');
  assert.deepEqual(work(['review', task.task, '--summary']).result, before);
  assert.deepEqual(work(rawPass).result.next, { ...first.next, revision: 1, input: catalog.pin.input });

  const guidance = conventions('prepare', [selection, catalog.pin, { kind: 'guidance', evidence: refs,
    proposed: { question: 'Which ordered lookup is used?', scope: [{}], materials: ['fixed wrapper implementation'],
      counterexamples: ['same first key with a different second key'] } }]).result;
  for (const local of [prepared, guidance]) {
    const { received } = conventions('collaborate', [local.revision]).result;
    assert.equal(received.revision, local.revision);
    assert.equal(received.change.kind, local.kind);
    assert.ok(received.evidence.every(row => row.reference.startsWith('review:')));
    const wire = JSON.stringify(received);
    assert.ok(!wire.includes('feed.flow') && !wire.includes(managed.evidence));
  }
  assert.equal(conventions('collaborate', [prepared.revision], { noExport: true }).error, 'out_of_scope');
  assert.equal(conventions('collaborate', [prepared.revision], { noShare: true }).error, 'out_of_scope');
  assert.equal(conventions('review', [prepared.revision], { deniedPath: 'feed.flow' }).error, 'out_of_scope');
  assert.equal(conventions('review', [prepared.revision], { unlistedPath: 'feed.flow' }).error, 'out_of_scope');
  assert.equal(conventions('review', [prepared.revision], { scope: 'other-domain' }).error, 'out_of_scope');
  assert.equal(conventions('review', [prepared.revision], { changedPath: 'feed.flow' }).error, 'stale_input');
  assert.equal(conventions('review', [prepared.revision], { wrongBytes: true }).error, 'unavailable');
  assert.equal(conventions('review', [prepared.revision], { version: 'changed-processing' }).error, 'stale_input');
  const forged = structuredClone(input);
  forged.input.evidence[0].reference = 'self-declared-evidence';
  assert.equal(conventions('prepare', [selection, catalog.pin, forged]).error, 'out_of_scope');
  const fromModel = conventions('prepare', [{ ...selection, site: fromRead.id }, catalog.pin, input]).result;
  assert.equal(conventions('trial', [fromModel.revision]).result.candidate.groups[0].state, 'needs_more');
});

test('directory observations retain the sealed source snapshot and check the original member version', () => {
  const flow = target => 'route ' + target + '\nwhen blocked\nreturn WAIT\nwrite crate READY\ncall dispatch\nreturn READY';
  const { source, work, conventions } = installation('directory-observations', {
    'front.flow': flow('transfer'), 'back.flow': flow('receive'),
  }, { local: true });
  const task = work(['build', '--source', 'catalog', '--goal-file', '-'], 'Check both registration sites').result;
  assert.equal(task.localObservations.length, 2);
  const item = task.items.find(row => row.investigation?.path === 'front.flow' && row.investigation.kind === 'observation').item;
  const raw = work(['read', task.task, '--item', item, '--source', 'catalog', '--path', 'front.flow',
    '--lines', '1-1', '--independent']).result;
  const { at: original, fact } = task.localObservations.find(row => row.at.path === 'front.flow');
  assert.equal(work(['submit', task.task, '--item', item, '--file', '-'], JSON.stringify({
    workspace: task.workspace, task: task.task, item, input: raw.input, revision: raw.revision,
    localObservations: { observationV: 1, observations: [{ at: original, fact }] },
  })).result.revision, 1);
  const whole = conventions('catalog', [{ task: task.task }]).result;
  assert.deepEqual(whole.sites.filter(row => row.route === 'managed').map(row => row.local.at.path).sort(),
    ['back.flow', 'front.flow'], JSON.stringify(whole.limits));
  assert.equal(whole.limits.includes('source_changed'), false);
  const scoped = conventions('catalog', [{ task: task.task, item }]).result;
  const site = scoped.sites.find(row => row.route === 'managed');
  assert.ok(scoped.sites.some(row => row.route === 'read' && row.local.at.snapshot === original.snapshot));
  const { at } = scoped.evidence.find(row => row.id === site.evidence);
  assert.equal(at.snapshot, site.local.at.snapshot);
  assert.equal(at.version, raw.version);
  assert.notEqual(at.snapshot, at.version);

  // Change the member outside the cited excerpt so a line-only check cannot pass.
  writeFileSync(join(source, 'front.flow'), flow('transfer').replace('when blocked', 'when locked'));
  const changed = conventions('catalog', [{ task: task.task }]).result;
  assert.deepEqual(changed.sites.filter(row => row.route === 'managed').map(row => row.local.at.path), ['back.flow']);
  assert.ok(changed.limits.includes('source_changed'));
  assert.equal(conventions('frame', [{ task: task.task, item, site: site.id }, scoped.pin]).error, 'stale_input');
});

test('installed observation uses fixed inventory, keeps missing dimensions unknown, and has a current proof receipt', () => {
  const sourceData = { format: 'synthetic-registry', unit: 'captured-assembly', dimensions: ['routing'], conditions: {},
    search: 'complete-ordered-key', dynamic: false, key: ['items', 'archive'],
    registrations: [{ id: 'one', key: ['items', 'retain'], value: 'retention-handler' }] };
  const { source, work, conventions, cli, migrate } = installation('local', {
    'dispatch.json': JSON.stringify(sourceData), 'plain.mjs': 'export function preserve(value) { return value; }',
  }, { project: 'JSON projection 1' });
  const task = work(['build', '--source', 'catalog', '--goal-file', '-'], 'Find the handler for the complete key').result;
  const item = task.items.find(row => row.investigation?.path === 'dispatch.json').item;
  const selection = { task: task.task, item };
  const raw = work(['read', task.task, '--item', item, '--source', 'catalog', '--path', 'dispatch.json', '--independent']).result;
  assert.equal(raw.result, 'ok');
  const catalog = cli({ operation: 'catalog', selection });
  const original = catalog.sites.find(row => row.route === 'discovery');
  selection.site = original.id;
  const lookup = { op: 'lookup', key: { from: 'field', name: 'key' }, table: 'registry' };
  const handler = rule('handler', lookup, [{ routing: { kind: 'members', values: [false] } }]);
  const kind = [{ purpose: 'support', reference: original.evidence }];
  const prepared = cli({ operation: 'prepare', selection, expected: catalog.pin, draft: proposal(handler, kind) });
  assert.equal(cli({ operation: 'review', revision: prepared.revision }).draft.input.rule.identity.output, 'handler');
  const actual = conventions('observe', [selection, catalog.pin], { released: handler }).result;
  assert.equal(actual.baseline.groups[0].state, 'needs_more');
  assert.equal(actual.baseline.groups[0].contributions[0].inputs[0].state, 'unchecked');
  assert.equal(conventions('observe', [selection, catalog.pin]).result.baseline.status, 'unsupported');
  assert.equal(conventions('receipt', ['use', actual.revision]).error, 'stale_input');
  assert.deepEqual(conventions('receipt', ['use', actual.revision], { released: handler }).result, actual);
  const explicitlyIrrelevant = rule('handler', lookup, [{ routing: { kind: 'irrelevant' } }]);
  const empty = conventions('observe', [selection, catalog.pin], { released: explicitlyIrrelevant }).result;
  assert.equal(empty.baseline.groups[0].state, 'unmatched');
  writeFileSync(join(source, 'unlisted.txt'), 'The fixed inventory has changed.');
  const partial = conventions('observe', [selection, catalog.pin], { released: explicitlyIrrelevant }).result;
  assert.equal(partial.baseline.groups[0].state, 'needs_more');
  assert.equal(partial.baseline.groups[0].contributions[0].reason, 'selection_or_inventory_unresolved');
  assert.equal(conventions('receipt', ['use', empty.revision], { released: explicitlyIrrelevant }).error, 'stale_input');

  const next = migrate(task.workspace);
  assert.equal(cli({ operation: 'review', revision: prepared.revision }, 4).result, 'stale_input');
  assert.equal(cli({ operation: 'review', revision: prepared.revision }, 0, next).revision, prepared.revision);
});
