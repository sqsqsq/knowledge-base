import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const output = mkdtempSync(join(tmpdir(), 'kb-source-survey-'));
after(() => rmSync(output, { recursive: true, force: true }));
const project = join(output, 'tsconfig.json');
writeFileSync(project, JSON.stringify({
  extends: resolve('tsconfig.json'),
  compilerOptions: { typeRoots: [resolve('node_modules/@types')] },
  include: [],
  files: [resolve('src/knowledge/reconstruction/source-survey.mts')],
}));
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--project', project, '--outDir', output],
  { stdio: 'inherit' });
const load = name => import(pathToFileURL(join(output, name)));
const { surveySources, independentMaterial, sourceRequirements, compareSurvey, sourceUses } =
  await load('knowledge/reconstruction/source-survey.mjs');
const { installedObservations, verifyLocalObservations, compareLocalObservations } =
  await load('knowledge/reconstruction/local-observations.mjs');
const { advance } = await load('investigation/advance.mjs');

const range = (source, snapshot, path, status, raw) => ({ source, snapshot, path, status, raw });
const partition = (source, snapshot, files, other = {}) => ({ source, snapshot, files, scope: 'production', listed: true, ...other });
const at = (path, line, other = {}) => ({ source: 'ui', path, snapshot: 's1', line, end: line, column: 1, ...other });
const batch = (...observations) => ({ observationV: 1, observations });
const readOrigin = { by: 'read', method: 'original review', processing: 'p1' };

test('source inventory survives zero exits, unsupported and unreadable raw inputs', () => {
  const sources = [partition('ui', 's1', {
    'old.legacy': 'a', 'parse.ts': 'b', 'limits.py': 'c', 'setup.toml': 'd', 'empty.js': 'e', 'missing': null,
  })];
  const ranges = [
    range('ui', 's1', 'old.legacy', 'unsupported', 'readable'),
    range('ui', 's1', 'parse.ts', 'partial', 'readable'),
    range('ui', 's1', 'limits.py', 'partial', 'over_budget'),
    range('ui', 's1', 'setup.toml', 'scanned', 'readable'),
    range('ui', 's1', 'empty.js', 'scanned', 'empty'),
    range('ui', 's1', 'outside.js', 'scanned', 'readable'),
  ];
  const survey = surveySources('p1', sources, ranges);
  const input = independentMaterial(survey, 'Where is the identifier passed on?');
  assert.deepEqual(input.partitions[0].members.map(({ path, raw }) => [path, raw]), [
    ['empty.js', 'empty'], ['limits.py', 'over_budget'], ['missing', 'not_read'],
    ['old.legacy', 'readable'], ['parse.ts', 'readable'], ['setup.toml', 'readable'],
  ]);
  assert.equal(input.partitions[0].members.some(member => 'syntax' in member), false);
  const entries = sourceRequirements(survey, { inventory: [], locations: [] });
  assert.deepEqual(entries.map(row => row.path).sort(), ['limits.py', 'missing', 'old.legacy', 'parse.ts', 'setup.toml']);
  for (const entry of entries) {
    assert.equal(entry.kind, 'raw');
    assert.deepEqual(entry.work.evidence, []);
    assert.deepEqual(entry.work.rows, []);
  }
  const revised = surveySources('p1', [partition('ui', 's2', { 'old.legacy': 'A', 'setup.toml': 'd', 'new.legacy': 'f' })],
    [range('ui', 's2', 'old.legacy', 'unsupported', 'readable'), range('ui', 's2', 'setup.toml', 'scanned', 'readable')]);
  assert.equal(compareSurvey(survey, revised).find(row => row.path === 'old.legacy').kind, 'changed');
  assert.equal(compareSurvey(survey, revised).find(row => row.path === 'new.legacy').kind, 'added');
  assert.equal(compareSurvey(survey, revised).find(row => row.path === 'parse.ts').kind, 'removed');
  assert.equal(compareSurvey(survey, survey).find(row => row.path === 'missing').kind, 'unknown');
  assert.equal(sourceRequirements(revised, { inventory: [], locations: [] }).find(row => row.path === 'old.legacy').work.item,
    entries.find(row => row.path === 'old.legacy').work.item);
  const reduced = surveySources('p1', [partition('ui', 's2', {}, { scope: 'revoked' })], []);
  assert.deepEqual(compareSurvey(survey, reduced), [{ source: 'ui', kind: 'unknown' }]);
});

test('global fixed-scope use lookup distinguishes complete empty, partial empty and stale ranges', () => {
  const sources = [partition('ui', 's1', { 'lookup.ts': 'a' }), partition('service', 's2', { 'save.ts': 'b' })];
  const ranges = [range('service', 's2', 'save.ts', 'scanned', 'readable')];
  const incomplete = sourceUses(surveySources('p1', sources,
    [...ranges, range('ui', 's1', 'lookup.ts', 'partial', 'readable')]), [], 'save');
  assert.equal(incomplete.status, 'needs_more');
  assert.deepEqual(incomplete.query.members, []);
  assert.deepEqual(incomplete.unresolved.map(row => row.path), ['lookup.ts']);
  assert.equal(sourceUses(surveySources('p1', sources, [
    ...ranges, range('ui', 'other', 'lookup.ts', 'scanned', 'readable'),
  ]), [], 'save').status, 'needs_more');
  const complete = sourceUses(surveySources('p1', sources,
    [...ranges, range('ui', 's1', 'lookup.ts', 'scanned', 'readable')]), [], 'save');
  assert.equal(complete.status, 'ok');
  assert.equal(complete.query.coverage, 'complete');
  assert.deepEqual(complete.query.members, []);
  const missingPage = surveySources('p1', [partition('ui', 's1', {}, { listed: false })], []);
  assert.equal(sourceUses(missingPage, [], 'save').status, 'needs_more');
});

test('cross-file use, addition and changed unused call site reopen the dependent query', () => {
  const nativeUse = { id: 'call-1', source: 'ui', path: 'lookup.ts', line: 2, kind: 'use', by: 'scan',
    uses: 'save', result: 'retained', evidence: ['ref-1'], matches: [] };
  const legacyOutput = { id: 'model-guess', source: 'ui', path: 'lookup.ts', kind: 'use', by: 'read', uses: 'save' };
  const survey = (snapshot, blob) => surveySources('p1', [
    partition('ui', snapshot, { 'lookup.ts': blob }), partition('service', 's2', { 'save.ts': 'b' }),
  ], [range('ui', snapshot, 'lookup.ts', 'scanned', 'readable'), range('service', 's2', 'save.ts', 'scanned', 'readable')]);
  const prior = survey('s1', 'v1');
  const ignored = sourceUses(prior, [nativeUse, legacyOutput], 'save');
  assert.deepEqual(ignored.members, [nativeUse]);
  const index = sourceRequirements(prior, { inventory: [nativeUse], locations: [] });
  const unmatched = index.find(row => row.kind === 'unmatched');
  assert.deepEqual(unmatched.work.rows, ['call-1']);
  assert.deepEqual(unmatched.work.evidence, ['ref-1']);
  const current = sourceUses(survey('s3', 'v2'), [{ ...nativeUse, evidence: ['ref-2'] }], 'save');
  const obligation = { id: 'service-outcome', claim: 'scope reviewed', outcome: 'supported',
    queries: [{ id: current.query.id, complete: true }] };
  const step = { item: 'service-outcome', input: 'scope', revision: 0 };
  const advanceQuery = (previous, query) => advance(previous, { step, obligations: [obligation], queries: [query] });
  assert.deepEqual(advanceQuery(advanceQuery(undefined, ignored.query).checkpoint, current.query).reopened.map(row => row.id),
    ['service-outcome']);
  const empty = sourceUses(prior, [legacyOutput], 'save');
  assert.deepEqual(advanceQuery(advanceQuery(undefined, empty.query).checkpoint, ignored.query).reopened.map(row => row.id),
    ['service-outcome']);
  const again = sourceUses(survey('s4', 'v1'), [{ ...nativeUse, evidence: ['ref-3'] }], 'save');
  assert.deepEqual(advanceQuery(advanceQuery(undefined, ignored.query).checkpoint, again.query).reopened, []);
});

test('installed local observations supplement registration and configuration at fixed positions', () => {
  const document = { source: 'ui', snapshot: 's1', path: 'routes.cfg', processing: 'p1',
    text: 'handler = register("case", "begin")\n' };
  const occurrence = at('routes.cfg', 1);
  const registration = { at: occurrence, fact: { kind: 'registration', role: 'declare', key: ['case', 'begin'], target: 'handler' } };
  const callback = { observationV: 1, version: 'private-1', observe: value => {
    assert.deepEqual(value, document);
    return batch(registration, { at: occurrence, fact: { kind: 'future-type' } });
  } };
  const managed = installedObservations('task-1', document, 'v1', callback);
  assert.equal(managed.observations.length, 1);
  assert.equal(managed.observations[0].by, 'managed');
  assert.equal(managed.observations[0].method, 'private-1');
  assert.equal(managed.locations[0].lines, '1-1');
  assert.equal(managed.locations[0].version, 'v1');
  assert.equal(managed.limits.length, 1);
  assert.deepEqual(installedObservations('task-1', document, 'v1', undefined).limits, []);
  assert.equal(installedObservations('task-1', document, 'v1', { ...callback, observationV: 2 }).observations.length, 0);
  const reading = verifyLocalObservations('task-2', readOrigin, batch(registration), [{ ...document, version: 'v1' }]);
  assert.equal(compareLocalObservations(managed.observations, reading.observations)[0].state, 'matched');
  const inverted = verifyLocalObservations('task-2', readOrigin,
    batch({ ...registration, fact: { ...registration.fact, key: ['begin', 'case'] } }), [{ ...document, version: 'v1' }]);
  assert.equal(compareLocalObservations(managed.observations, inverted.observations)[0].state, 'changed');
  const survey = surveySources('p1', [partition('ui', 's1', { 'routes.cfg': 'v1' })],
    [range('ui', 's1', 'routes.cfg', 'unsupported', 'readable')]);
  const inventory = [
    { id: 'early', kind: 'exit', by: 'scan', source: 'ui', path: 'routes.cfg', evidence: [], returns: 'missing' },
    { id: 'normal', kind: 'exit', by: 'scan', source: 'ui', path: 'routes.cfg', evidence: [], returns: 'accepted' },
  ];
  const before = structuredClone(inventory);
  const reference = sourceRequirements(survey, { inventory, locations: managed.locations },
    [...managed.observations, ...reading.observations]);
  assert.deepEqual(reference.find(row => row.kind === 'observation').observations, [managed.observations[0].id]);
  assert.deepEqual(inventory, before);
});

test('direct review binds valued observations and message roles to supported, authorized raw positions', () => {
  const request = at('integration.unknown', 7);
  const handler = at('binding.spec', 2, { source: 'server', snapshot: 's2' });
  const field = { at: request, fact: { kind: 'field', from: 'token', to: 'caseId', mode: 'copy' },
    premises: ['case exists'], basis: [{ role: 'receiving field', at: handler }] };
  const message = { at: handler, fact: { kind: 'message', direction: 'receive', name: 'CaseReady',
    version: '3', correlation: ['caseId'], replyWhen: 'pending' }, limits: ['message delivery not observed'] };
  const raw = [
    { ...request, version: 'v1', lines: '7-7', text: 'send CaseReady(caseId: token)' },
    { ...handler, version: 's2', lines: '2-2', text: 'on CaseReady 3(caseId) when pending' },
  ];
  const read = verifyLocalObservations('task', readOrigin, batch(field, message), raw);
  assert.equal(read.limits.length, 0);
  assert.equal(read.locations.length, 2);
  assert.equal(read.observations.find(row => row.fact.kind === 'field').evidence.length, 2);
  assert.deepEqual(read.observations.find(row => row.fact.kind === 'message').fact, message.fact);
  assert.equal(compareLocalObservations([], read.observations).every(row => row.state === 'only_read'), true);
  const bad = [ { ...request, snapshot: 'obsolete' }, { ...request, column: 200 },
    { ...request, end: 8 }, { ...request, path: '../integration.unknown' } ];
  for (const position of bad) assert.equal(
    verifyLocalObservations('task', readOrigin, batch({ ...field, at: position }), raw).observations.length, 0);
  const unauthorized = verifyLocalObservations('task', readOrigin, batch(field, message), raw.slice(0, 1));
  assert.deepEqual(unauthorized.locations, []);
  assert.deepEqual(unauthorized.observations, []);
  assert.ok(unauthorized.limits.length);
});
