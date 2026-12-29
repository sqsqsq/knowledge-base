import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';
import { preciseReadback } from '../examples/enterprise-reading/readback.mjs';

const fixture = mkdtempSync(join(process.env.KB_COVERAGE_TEST_PARENT ?? tmpdir(), 'source-coverage-'));
after(() => rmSync(fixture, { force: true, recursive: true }));
const root = join(fixture, 'w');
const sources = join(fixture, 'workflow');
const bounded = join(fixture, 'bounded');
const knowledge = join(fixture, 'knowledge');
const hooks = join(fixture, 'hooks');
for (const directory of [root, sources, bounded, knowledge, hooks]) mkdirSync(directory);
buildWorkspace(root, { version: '0.1.0' });
const kit = name => import(pathToFileURL(join(root, 'kit', name)).href);
const app = await kit('api/workspace.mjs');
const { workspace } = app;
const { sourceCoverage, coverageGaps, observedCoverageQueries, observedConventionUses, reviewCoverageImpact } =
  await kit('api/source-coverage.mjs');
const { assembleManagedWorkspace } = await kit('api/managed-workspace.mjs');
const { identifier } = await kit('knowledge/identity.mjs');
const { renderRecord } = await kit('knowledge/format.mjs');
const { loadPages } = await kit('access/pages.mjs');
const { canonical, digest } = await kit('shared/values.mjs');
const { storedEvidence } = await kit('knowledge/merge.mjs');
const { recognizeConventions } = await kit('api/conventions.mjs');

async function publishKnownGap(report, check) {
  const access = await kit('api/access.mjs');
  const { assemble } = await kit('access/fragments.mjs');
  const remote = new Map(), catalog = new Map();
  const target = 'workflow-information', audience = 'authorized-operators';
  const directory = join(fixture, 'readback');
  mkdirSync(directory);
  let lostInTransit = false;
  const hooks = preciseReadback({ file: snapshot => join(directory, snapshot + '.json'),
    open: access.openProjectionFiles, assemble, catalog,
    fetch: page => remote.get(page.digest) ?? [],
    read(request, read) {
      const actual = read(request);
      return !lostInTransit || !actual ? actual :
        { ...actual, events: actual.events.filter(event => event.kind !== 'gap') };
    },
    project({ view, withdrawn, coverageGaps }) {
      return app.projectPublished(view, { namespace: 'fixture', lineage: target,
        semanticVersion: 'kb.reading/1', knownAt: '2026-04-01T00:00:00.000Z', policy: 'test' },
      (object, revision) => {
        const page = loadPages({ root: knowledge, commit: revision }).find(row => row.record.id === object);
        return page && { record: page.record, content: page.text, body: page.body, visible: true,
          origin: { namespace: 'fixture', revision, path: page.path, blob: git(knowledge, 'rev-parse', revision + ':' + page.path) } };
      }, [], withdrawn, coverageGaps);
    },
  });
  let disclose = false;
  const member = id('register');
  const publicationTarget = { id: target, audience, mode: 'copy', authorize: () => true,
    fetch: page => remote.get(page.digest) ?? [], search: () => [],
    send(delivery) {
      for (const [digest, pieces] of Map.groupBy(delivery.pieces, piece => piece.digest)) remote.set(digest, pieces);
      return { id: delivery.id, status: 'accepted' };
    },
    coverageGaps(request) {
      assert.equal(request.revision, report.formal.revision);
      return disclose ? [...coverageGaps(report, report.formal, (_question, item) => item === check ? member : undefined),
        { root: member, owner: 'unauthorized-owner', relation: 'uses', direction: 'in' }] : [];
    },
    ...hooks };
  const publication = { ledger: app.publicationLedger(root), target: alias => alias === target ? publicationTarget : undefined };
  const run = app.assemble(root, { ...fixturePorts, publication });
  const proposed = () => run(['publish', '--target', target, '--revision', report.formal.revision]);
  const verification = intent => run(['verify', '--target', target, '--manifest', intent.manifest]);
  function activate(intent, verified) {
    assert.equal(verified.result, 'verified');
    for (const group of verified.groups) app.activate(publication, target, intent.manifest, group.group);
  }
  const first = proposed();
  activate(first, verification(first));
  disclose = true;
  publicationTarget.coverageVersions = { [member]: 'current-disclosed-coverage-receipt' };
  const second = proposed();
  assert.equal(second.result, 'recorded');
  assert.equal(second.groups.length, 1);
  lostInTransit = true;
  assert.equal(verification(second).result, 'unverified');
  lostInTransit = false;
  activate(second, verification(second));
  const bind = () => app.bindPublished(publication, target, { tenant: 'fixture', reader: 'operator' },
    key => hooks.readback.projection.expected(key)?.view);
  const binding = bind();
  assert.ok(!JSON.stringify(catalog.get(binding.current)).includes('unauthorized-owner'));
  const read = access.enterpriseReading({ bind, query: hooks.readback.projection.query, cursorKey: Buffer.alloc(32, 2) });
  const direct = access.readerV2(read)({ providerV: 2, target, snapshot: binding.current,
    requestId: 'known-gap', op: 'neighbors', roots: [member], relation: 'uses', direction: 'in' });
  assert.equal(direct.coverage.state, 'limited');
  assert.deepEqual(direct.items.map(row => row.from), [id('keep')]);
  const ask = app.assemble(root, { ...fixturePorts, providerV2: read, queryTarget: target });
  const answer = ask(['ask', '--question-file', '-'], 'What uses register?');
  assert.equal(answer.status, 'partial');
  assert.ok(answer.gaps.some(gap => gap.includes('neighbors')), JSON.stringify(answer.gaps));
  assert.ok(answer.findings.flatMap(row => row.relationLimits ?? []).some(limit =>
    limit.roots.includes(member) && limit.relation === 'uses' && limit.direction === 'in'));
  assert.ok(answer.registration.scope.some(row => row.use === id('keep')));

  // A judgement about an object changes no page. It is still published as a new snapshot, and only once it reads back whole.
  const { domainView } = await kit('knowledge/domain/view.mjs');
  const { endpointOf, memberDigest, memberOf, proposalDigest } = await kit('knowledge/domain/statement.mjs');
  const { identities } = await kit('knowledge/projection/formal-identity.mjs');
  const revision = report.formal.revision, records = loadPages({ root: knowledge, commit: revision }).map(row => row.record);
  const pages = new Map(records.map(row => [row.id, row])), refs = new Map(records.flatMap(row => identities(row, revision)).map(row => [row.id, row.ref]));
  const subject = records.find(row => row.type !== 'Evidence' && row.claims?.length && row.evidence?.length), [basis] = subject.evidence;
  const said = { format: 'kb.domain-statement/1', id: 'ds.called', kind: 'label', space: 'clinic', valid: { from: null, until: null }, label: 'sign-in',
    subject: endpointOf(subject, subject.id + '/' + subject.claims[0].id), basis: [{ member: basis, digest: memberDigest(memberOf(pages.get(basis), basis)) }], reason: 'The desk calls it so.' };
  const statement = { ...said, decision: 'review#' + proposalDigest(said) };
  const expected = ({ snapshot }) => domainView([statement], { pages }, { target, audience, snapshot, knownAt: '2026-04-01T00:00:00.000Z', ref: id => refs.get(id), statementRef: id => revision + '/' + id }).view;
  let served = () => undefined;
  hooks.readback.domain = { expected, query: key => served(key) };
  publicationTarget.coverageVersions = { ...publicationTarget.coverageVersions, [subject.id]: 'with-judgements' };
  const third = proposed();
  assert.equal(third.groups.length, 1);
  for (const missing of [() => undefined, key => ({ ...expected(key), rows: [] }), key => expected({ snapshot: key.snapshot + '0' })]) {
    served = missing;
    assert.equal(verification(third).result, 'unverified');
  }
  served = expected;
  activate(third, verification(third));
  const next = bind(), now = access.enterpriseReading({ bind, query: hooks.readback.projection.query, cursorKey: Buffer.alloc(32, 2) });
  assert.notEqual(next.current, binding.current);
  const both = access.assemble(() => { throw new Error('No older reader'); }, now, key => key.snapshot === next.current ? { view: served(key), cursorKey: Buffer.alloc(32, 3), scope: 'operator', visible: () => true } : 'version_mismatch');
  const asked = snapshot => both({ domainV: 1, requestId: 'called', target, snapshot, op: 'lookup', name: 'sign-in', space: 'clinic', asOf: '2026-05-01T00:00:00Z' });
  assert.deepEqual([asked(next.current).status, asked(next.current).items.map(row => row.id), asked(binding.current).status], ['ok', [subject.id], 'version_mismatch']);
}

function git(directory, ...args) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' });
  return execFileSync('git.exe', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + hooks, ...args], { cwd: directory, env, encoding: 'utf8' }).trim();
}

function commit(directory, message) {
  git(directory, 'add', '--', '.');
  git(directory, 'commit', '-qm', message);
  return git(directory, 'rev-parse', 'HEAD');
}

function run(action, input) {
  return workspace(root, { sources: [], apply: false, ...action }, input, fixturePorts);
}

const identity = name => ({ namespace: 'example.workflow', key: name, period: '1' });
const id = name => identifier(identity(name), []);
const scope = 'Document handling';
const meaningFor = (from, to) => ({ kind: 'relation', relation: 'uses', from: id(from), to: id(to) });
const host = {
  sourceCoverageV: 1,
  authorize: () => true,
  interpret(frame) {
    return frame.anchors.filter(anchor => anchor.kind !== 'raw').flatMap(anchor => anchor.rows.flatMap(row => {
      if (row.kind === 'use' && row.target === 'register' && row.entry !== 'register') {
        assert.ok(frame.read(row.evidence[0]).includes('register('));
        const meaning = meaningFor(row.entry, row.target);
        return [{ anchor: anchor.id, reason: row.entry, evidence: [row.evidence[0]], meaning,
          question: { root: meaning.to, relation: 'uses', direction: 'in' } }];
      }
      if (row.kind === 'exit' && row.entry === 'release' && row.effects?.sends.length) {
        const guard = anchor.facts.find(fact => row.when.some(([id, positive]) => id === fact.id && positive));
        const condition = /^(\w+)\s*===\s*"([^"]+)"$/.exec(guard?.test ?? '');
        assert.ok(condition, guard?.test);
        const effect = { state: 'unchanged', returns: row.output.value, sends: row.effects.sends };
        return [{ anchor: anchor.id, reason: 'conditional authorization', evidence: [row.evidence[0]],
          meaning: { kind: 'rule', controls: id('register'), use: id(row.entry),
            scope, event: row.entry, when: { [condition[1]]: condition[2] }, effect },
          question: { root: id('register'), relation: 'uses', direction: 'in' } }];
      }
      return [];
    }));
  },
};
let coverageAllowed = true;
let earlierChecks = [];
const fixturePorts = { version: 'coverage-fixture', sourceCoverage: { ...host, authorize: () => coverageAllowed,
  retained: () => earlierChecks } };

test('actual W and exact K locate the first loss of a usage or conditional effect', async t => {
  git(sources, 'init', '-q', '-b', 'main', '--template=' + hooks);
  git(knowledge, 'init', '-q', '-b', 'main', '--template=' + hooks);
  writeFileSync(join(sources, 'workflow.mjs'), [
    'function register(key) { return key; }',
    'export function keep(key) { const receipt = register(key); return receipt; }',
    'export function release(key, risk) {',
    '  const receipt = register(key);',
    '  if (risk === "high") { send({ type: "authorization", receipt }); return "waiting"; }',
    '  return "released";',
    '}',
    '',
  ].join('\n'));
  writeFileSync(join(bounded, 'closed.mjs'), 'export function independent(key) { return key; }\n');
  commit(sources, 'workflow');
  git(knowledge, 'commit', '-q', '--allow-empty', '-m', 'initial');
  assert.equal(run({ command: 'init', apply: true }, JSON.stringify({
    format: 1, sources: [{ id: 'workflow', kind: 'git', root: '../workflow' },
      { id: 'bounded', kind: 'directory', root: '../bounded' }],
    knowledge: { id: 'shared', root: '../knowledge', ref: 'refs/heads/main' },
  })).result, 'applied');
  const start = run({ command: 'build', sources: ['workflow'] }, 'Investigate document usage');
  const traced = run({ command: 'resume', task: start.task, uses: 'register' });
  const boundedTask = run({ command: 'build', sources: ['bounded'] }, 'Check a fully surveyed range');
  const empty = run({ command: 'resume', task: boundedTask.task, uses: 'archive' });
  assert.equal(traced.query.members.length, 2);
  assert.equal(empty.query.coverage, 'complete');
  const { items } = run({ command: 'review', task: start.task }).sourceCoverage;
  const byReason = (items, reason) => items.find(item => item.assertion.reason === reason);
  const keep = byReason(items, 'keep');
  const release = byReason(items, 'release');
  const conditional = byReason(items, 'conditional authorization');
  assert.ok(conditional);
  assert.throws(() => sourceCoverage(root, start.task, { ...host, authorize: () => false }), { result: 'out_of_scope' });
  assert.equal(release.candidate.state, 'missing');
  const expected = release.assertion.question;
  const evidence = keep.assertion.evidence;
  const claim = { kind: 'implementation', scope, text: 'Document handling', evidence };
  const object = (name, type) => ({ ...claim, subject: name, form: 'object',
    detail: { type, name, identity: identity(name) } });
  const link = (from, to, proof = evidence) => ({ ...claim, subject: from, evidence: proof, form: 'link',
    detail: { rel: 'uses', to } });
  const objects = [object('register', 'Capability'), object('keep', 'Scenario'), object('release', 'Scenario')];
  function submit(step, claims, task = start.task) {
    const accepted = run({ command: 'submit', task }, JSON.stringify({
      workspace: start.workspace, task, item: step.item, input: step.input, revision: step.revision, claims,
    }));
    assert.ok(accepted.revision > step.revision);
    return accepted;
  }
  const field = { ...claim, subject: 'release', evidence: release.assertion.evidence, form: 'field',
    detail: { name: 'receipt', value: 'registered' } };
  const one = submit(traced.next, [...objects, field, link('keep', 'register')]);
  const partial = sourceCoverage(root, start.task, host);
  assert.equal(byReason(partial.items, 'keep').candidate.state, 'traced');
  assert.equal(byReason(partial.items, 'release').candidate.state, 'description_only');
  assert.equal(byReason(partial.items, 'release').firstDifference, 'candidate');
  assert.equal(byReason(partial.items, 'conditional authorization').candidate.state, 'missing');
  const qualified = link('release', 'register', release.assertion.evidence);
  const narrow = submit(one.next, [...objects, field, link('keep', 'register'), {
    ...qualified, detail: { ...qualified.detail, scope: 'Pilot only' },
  }]);
  assert.deepEqual(byReason(run({ command: 'review', task: start.task }).sourceCoverage.items, 'release').candidate.differences,
    ['role_scope_or_qualifier']);
  const stagedPartial = run({ command: 'prepare', task: start.task });
  assert.ok(stagedPartial.coverage.held.includes(id('release')));
  assert.ok(stagedPartial.changes.added.some(change => change.id === id('keep')));
  assert.ok(!stagedPartial.changes.added.some(change => change.id === id('release')));
  const restrictedRole = submit(narrow.next, [...objects, field, link('keep', 'register'), {
    ...qualified, detail: { ...qualified.detail, role: 'Only a secondary role' },
  }]);
  assert.deepEqual(byReason(run({ command: 'review', task: start.task }).sourceCoverage.items, 'release').candidate.differences,
    ['role_scope_or_qualifier']);
  const wrong = submit(restrictedRole.next, [...objects, field, link('keep', 'register'),
    link('register', 'release', release.assertion.evidence)]);
  assert.deepEqual(byReason(sourceCoverage(root, start.task, host).items, 'release').candidate.differences, ['direction']);
  const inactive = async () => ({ status: 'raw', reason: 'inactive' });
  const managed = assembleManagedWorkspace(root, fixturePorts, { select: inactive, recheck: inactive },
    { conventionWorkspaceV: 1, grant: () => ({ actor: 'reviewer', scope: 'document-workflow' }) });
  const earlier = workspace(root, { command: 'prepare', task: start.task, apply: false, sources: [] },
    undefined, { version: fixturePorts.version });
  assert.equal(earlier.coverage, undefined);
  await assert.rejects(() => managed.beforeMerge(start.task, earlier.key),
    { result: 'stale_input', message: '来源覆盖要求已启用，请重新核对并准备' });
  const work = run({ command: 'build', sources: ['workflow'] }, 'Summarize receipt fields');
  const nextWork = sourceCoverage(root, work.task, host);
  const newProof = byReason(nextWork.items, 'keep').assertion.evidence;
  const newReleaseProof = byReason(nextWork.items, 'release').assertion.evidence;
  submit(work.next, [...objects.map(object => ({ ...object, evidence: newProof })), { ...field, evidence: newReleaseProof }], work.task);
  const rewritten = byReason(sourceCoverage(root, work.task, host).items, 'release');
  assert.equal(rewritten.id, release.id);
  assert.equal(rewritten.candidate.state, 'description_only');

  // Final candidate is assembled by the original workspace from its actual submissions.
  submit(wrong.next, [...objects, field, link('keep', 'register'), link('release', 'register', release.assertion.evidence)]);
  const initialPreparation = await managed.run(['prepare', start.task]);
  earlierChecks = [{ id: 'original-receipt:unclosed-check', partition: partial.pin.partitions[0], question: expected }];
  const alternate = await managed.run(['prepare', start.task]);
  assert.notEqual(alternate.key, initialPreparation.key);
  await assert.rejects(() => managed.beforeMerge(start.task, initialPreparation.key), { result: 'stale_input' });
  assert.equal((await managed.beforeMerge(start.task, alternate.key)).key, alternate.key);
  earlierChecks = [];
  const prepared = await managed.run(['prepare', start.task]);
  assert.equal(prepared.key, initialPreparation.key);
  assert.equal((await managed.run(['prepare', start.task])).key, prepared.key);
  await assert.rejects(() => managed.beforeMerge(start.task, alternate.key), { result: 'stale_input' });
  assert.equal(prepared.result, 'prepared');
  assert.equal(prepared.coverage.checks.find(check => check.id === release.id).candidate, 'traced');
  coverageAllowed = false;
  await assert.rejects(() => managed.beforeMerge(start.task, prepared.key), { result: 'out_of_scope' });
  coverageAllowed = true;
  assert.equal((await managed.beforeMerge(start.task, prepared.key)).coverage.fingerprint, prepared.coverage.fingerprint);
  git(knowledge, 'apply', '--', join(root, prepared.patch));
  const full = commit(knowledge, 'approved relationships');
  let report = sourceCoverage(root, start.task, host);
  assert.equal(report.formal.revision, full);
  const adopted = (await managed.run(['status', start.task])).adoption;
  assert.equal(adopted.result, 'visible');
  assert.equal(adopted.coverage.formal.revision, full);
  assert.equal(byReason(report.items, 'release').formal.state, 'traced');
  assert.equal(byReason(report.items, 'keep').formal.state, 'traced');
  const published = loadPages({ root: knowledge, commit: full });
  const releaseRecord = published.find(page => page.record.id === id('release'));
  const conditionalProof = storedEvidence(start.locations.find(row => row.id === conditional.assertion.evidence[0]));
  writeFileSync(join(knowledge, 'kb', conditionalProof.id + '.md'), renderRecord(conditionalProof));
  const meaning = conditional.assertion.meaning;
  const observedClause = { id: 'high', label: 'High risk', kind: 'implementation', text: 'Release outcome',
    scope, event: 'release', applies_to: id('release'), evidence: [conditionalProof.id],
    when: { all: [{ [Object.keys(meaning.when)[0]]: Object.values(meaning.when)[0] }] },
    effect: { ...meaning.effect, sends: [] } };
  const rule = { id: 'conditional-release', name: 'Release authorization', type: 'BusinessRule', controls: id('register'),
    stateless: 'Run once per instance', evidence: [conditionalProof.id], claims: [observedClause] };
  const rulePath = join(knowledge, 'kb', rule.id + '.md');
  writeFileSync(rulePath, renderRecord(rule));
  // Publish a field summary with no outgoing use. The K reader uses the exact new Git object.
  const revisedRecord = { ...releaseRecord.record, links: [] };
  writeFileSync(join(knowledge, releaseRecord.path), renderRecord(revisedRecord, releaseRecord));
  const reduced = commit(knowledge, 'omit a necessary usage');
  report = sourceCoverage(root, start.task, host);
  assert.equal(report.formal.revision, reduced);
  assert.equal(byReason(report.items, 'release').firstDifference, 'formal');
  assert.equal(byReason(report.items, 'keep').formal.state, 'traced');
  assert.deepEqual(byReason(report.items, 'conditional authorization').formal.differences, ['effect.sends']);
  assert.deepEqual(report.gaps(() => undefined), []);
  assert.deepEqual(report.gaps((_question, check) => check === release.id ? id('register') : undefined),
    [{ ...expected, owner: id('register') }]);
  const disclosing = {
    ...host,
    interpret(frame) {
      const original = host.interpret(frame);
      const a = original.find(row => row.reason === 'release');
      const b = original.find(row => row.reason === 'keep');
      return [...original, { ...a, reason: 'unrelated evidence', evidence: b.evidence },
        { ...a, meaning: meaningFor('register', 'release'),
          question: { root: id('register'), relation: 'uses', direction: 'out' } }];
    },
  };
  const contradictory = sourceCoverage(root, start.task, disclosing);
  assert.equal(byReason(contradictory.items, 'unrelated evidence').issue, 'source_basis_invalid');
  const alternatives = byReason(contradictory.items, 'release');
  assert.equal(alternatives.issue, 'interpretation_conflict');
  assert.deepEqual(alternatives.questions.map(item => item.direction), ['in', 'out']);
  assert.deepEqual(contradictory.gaps((_question, check) => check === alternatives.id ? id('register') : undefined)
    .map(item => item.direction), ['in', 'out']);
  const carried = sourceCoverage(root, work.task, { ...host, interpret: () => [], retained: () => [{
    id: release.id, partition: report.pin.partitions[0], question: expected,
  }] });
  assert.equal(carried.retained.find(item => item.id === release.id).reason, 'prior_check');
  writeFileSync(rulePath, renderRecord({ ...rule, claims: [{ ...observedClause, when: {}, effect: meaning.effect }] }));
  commit(knowledge, 'lose the high-risk predicate');
  report = sourceCoverage(root, start.task, host);
  assert.deepEqual(byReason(report.items, 'conditional authorization').formal.differences, ['condition']);
  writeFileSync(rulePath, renderRecord({ ...rule, claims: [{ ...observedClause, effect: meaning.effect }] }));
  commit(knowledge, 'preserve the authorization action');
  report = sourceCoverage(root, start.task, host);
  assert.equal(byReason(report.items, 'conditional authorization').formal.state, 'traced');
  await publishKnownGap(report, release.id);

  const queries = observedCoverageQueries(sourceCoverage(root, boundedTask.task, host, fixturePorts));
  const searched = queries.find(query => query.locator === 'archive');
  assert.equal(searched.outcome, 'empty');
  assert.ok(searched.replayed);
  assert.ok(searched.fingerprint);
  writeFileSync(join(fixture, 'receipt.json'), JSON.stringify({
    reference: 'existing-validation-receipt:empty', locator: searched.locator, outcome: searched.outcome,
    partitions: searched.partitions, fingerprint: searched.fingerprint,
  }));
  await t.test('managed receipts replay removed selection basis and old empty queries after W closes', checkClosedWork);
});

async function checkClosedWork() {
  const archived = join(fixture, 'offline-workspace');
  renameSync(join(root, '.kb'), archived);
  const empty = JSON.parse(readFileSync(join(fixture, 'receipt.json'), 'utf8'));
  const locator = 'framework-register';
  const configuration = { kind: 'configuration', key: 'effective-registrations', revision: '1' };
  const independent = { kind: 'evidence', key: 'approved-use-selection', revision: '1' };
  const partition = empty.partitions[0];
  const basis = { source: partition.source, snapshot: partition.snapshot, version: 'fixed', path: 'workflow.mjs', digest: 'fixed' };
  const rule = { conventionV: 1, identity: { family: 'lookup', role: 'dispatch', output: 'handler' },
    scope: [{ enabled: { kind: 'members', values: [true] } }],
    operation: { op: 'lookup', table: 'handlers', key: { from: 'field', name: 'key' } } };
  const binding = { conventionV: 1, installation: 'R1', processing: 'installed',
    rules: [{ reference: 'lookup-runtime', rule, evidence: ['actual-source'] }] };
  const observed = value => ({ state: 'known', value, evidence: ['actual-source'] });
  function use(key, configuration) {
    const result = recognizeConventions(binding, {
      site: locator, unit: 'workflow', processing: binding.processing, task: 'fixed-input',
      fields: { key: observed([key]) }, context: { enabled: configuration ? observed(true) : { state: 'unknown' } },
      tables: { handlers: { rows: [{ id: 'standard', key: ['standard'], value: 'local', evidence: ['actual-source'] }],
        coverage: configuration ? observed('complete') : { state: 'unknown' } } },
      evidence: [{ id: 'actual-source', route: 'native', at: basis, origin: 'configuration-observation' }],
    });
    return observedConventionUses(result)[0];
  }
  const before = use('missing', true);
  assert.equal(before.outcome, 'unmatched');
  assert.deepEqual(before.lookup.matches, []);
  const after = use('missing', false);
  assert.equal(after.outcome, 'limited');
  const fingerprint = value => digest(canonical([value.outcome, value.lookup, value.result]));
  const original = { reference: 'existing-validation-receipt:unmatched', partitions: empty.partitions,
    locator, outcome: before.outcome, fingerprint: fingerprint(before), basis: [[configuration]],
    method: { installation: before.installation, revision: before.revision } };
  const selected = { ...original, reference: 'existing-validation-receipt:business-exclusion',
    outcome: 'excluded', basis: [[configuration], [independent]] };
  const crossPartition = { ...original, reference: 'existing-validation-receipt:cross-partition-config',
    partitions: [{ ...partition, scope: 'independent-code-partition' }] };
  const unrelated = { ...original, reference: 'existing-validation-receipt:unrelated',
    partitions: [{ ...partition, scope: 'different-scope' }], basis: [[independent]] };
  const receipts = [empty, original, selected, crossPartition, unrelated];
  const replayed = [];
  const authority = {
    uses() { return JSON.parse(JSON.stringify(receipts)); },
    replay(row) {
      replayed.push(row.reference);
      if ([original.reference, crossPartition.reference].includes(row.reference)) return { state: 'visible', partitions: row.partitions,
        outcome: after.outcome, complete: false, fingerprint: fingerprint(after) };
      return { state: 'limited', partitions: row.partitions };
    },
  };
  const change = { partitions: [partition], cause: 'changed', changed: [configuration] };
  const inactive = async () => ({ status: 'raw', reason: 'inactive' });
  const managed = assembleManagedWorkspace(root, { ...fixturePorts, sourceCoverage: { ...host, impact: authority } },
    { select: inactive, recheck: inactive }, { conventionWorkspaceV: 1, grant: () => undefined });
  let impact = await managed.coverageImpact(change);
  assert.deepEqual(impact.map(row => row.action), ['recheck', 'recheck', 'preserve', 'recheck', 'preserve']);
  assert.equal(impact[0].expanded, true);
  assert.deepEqual(replayed, [empty.reference, original.reference, crossPartition.reference]);
  impact = await reviewCoverageImpact({ uses: () => [original], replay: () => ({
    state: 'visible', partitions: empty.partitions, outcome: before.outcome, complete: true, fingerprint: fingerprint(before),
  }) }, change);
  assert.equal(impact[0].reason, 'replayed_equivalent');
  const removal = { state: 'removed', partitions: empty.partitions, complete: true, witness: 'confirmed-source-removal' };
  for (const [cause, action] of [['withdrawn', 'limit'], ['removed', 'retire']]) {
    impact = await reviewCoverageImpact({ uses: () => [original], replay: () => removal }, { ...change, cause });
    assert.equal(impact[0].action, action);
  }
  impact = await reviewCoverageImpact({ uses: () => [], replay: assert.fail }, { ...change, cause: 'withdrawn' });
  assert.deepEqual(impact, []);
}

test('a partial raw read stays open and a verified local citation reaches both review and preparation', () => {
  const w = join(fixture, 'raw-workspace');
  const source = join(fixture, 'raw-source');
  const k = join(fixture, 'raw-knowledge');
  mkdirSync(join(w, '.agents', 'kb'), { recursive: true });
  copyFileSync(new URL('../skills/workspace/guide.md', import.meta.url), join(w, '.agents', 'kb', 'guide.md'));
  for (const directory of [source, k]) {
    mkdirSync(directory);
    git(directory, 'init', '-q', '-b', 'main', '--template=' + hooks);
  }
  git(k, 'commit', '-q', '--allow-empty', '-m', 'empty');
  const path = 'receipt.odd';
  writeFileSync(join(source, path), 'Release uses registration.\n\nUnclassified material.\n\nSpecial approval still uses registration.\n');
  const snapshot = commit(source, 'independent raw material');
  const scoped = { sourceCoverageV: 1, authorize: () => true,
    closeRaw: frame => frame.anchors.filter(row => row.kind === 'raw').map(row => row.id),
    interpret(frame) {
      const occurrence = frame.anchors.find(anchor => anchor.local.some(row => row.fact.kind === 'use'));
      if (!occurrence) return [];
      const observation = occurrence.local.find(row => row.fact.kind === 'use');
      assert.match(frame.read(observation.evidence[0]), /Release uses registration/);
      return [{ anchor: occurrence.id, reason: 'raw local purpose', evidence: [observation.evidence[0]],
        meaning: meaningFor('release', 'register') }];
    },
  };
  function invoke(action, input) {
    return workspace(w, { sources: [], apply: false, ...action }, input, { version: 'raw-fixture', sourceCoverage: scoped });
  }
  invoke({ command: 'init', apply: true }, JSON.stringify({ format: 1, sources: [{ id: 'source', kind: 'git', root: source }],
    knowledge: { id: 'raw-knowledge', root: k, ref: 'refs/heads/main' } }));
  const start = invoke({ command: 'build', sources: ['source'] }, 'Raw publication routes');
  const raw = start.items.find(item => item.investigation?.kind === 'raw');
  const args = { task: start.task, item: raw.item };
  const read = invoke({ command: 'read', ...args, source: 'source', path, lines: '1-1', independent: true });
  const submit = (next, body) => invoke({ command: 'submit', ...args }, JSON.stringify({
    workspace: start.workspace, ...args, input: next.input, revision: next.revision, ...body,
  }));
  submit(read.next, { localObservations: { observationV: 1, observations: [{
    at: { source: 'source', snapshot, path, line: 1, end: 1, column: 1 },
    fact: { kind: 'use', target: 'register', result: 'receipt' },
  }] } });
  const resumed = invoke({ command: 'resume', ...args });
  const proof = resumed.localReading.observations[0].evidence[0];
  const claim = { kind: 'implementation', scope, text: 'Local source witness', evidence: [proof] };
  const object = (name, type) => ({ ...claim, subject: name, form: 'object',
    detail: { name, type, identity: identity(name) } });
  assert.ok(submit(resumed.next, { claims: [object('register', 'Capability'), object('release', 'Scenario'),
    { ...claim, subject: 'release', form: 'link', detail: { rel: 'uses', to: 'register' } }] }).revision);
  const review = () => invoke({ command: 'review', task: start.task }).sourceCoverage;
  const report = review();
  const use = report.items.find(item => item.assertion.reason === 'raw local purpose');
  assert.equal(use.candidate.state, 'traced');
  const remaining = report.items.find(item => item.anchor.kind === 'raw');
  assert.equal(remaining.issue, 'raw_text_incomplete');
  assert.equal(remaining.anchor.raw.fullText, false);
  const prepared = invoke({ command: 'prepare', task: start.task });
  assert.ok(prepared.coverage.pending.includes(remaining.id));
  assert.ok(prepared.coverage.checks.some(item => item.id === use.id && item.candidate === 'traced'));
  const full = invoke({ command: 'read', ...args, source: 'source', path, independent: true });
  assert.match(full.content, /Special approval/);
  assert.ok(!review().items.some(item => item.anchor.kind === 'raw' && item.disposition === 'unresolved'));
});
