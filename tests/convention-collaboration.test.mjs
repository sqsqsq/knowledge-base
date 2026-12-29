import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace, compile } from '../scripts/build.mjs';
import { evaluatorState, read, state, write } from './fixtures/convention-collaboration.mjs';

const parent = process.env.KB_CONVENTION_TEST_TMP ?? tmpdir();
const temp = mkdtempSync(join(parent, 'kb-convention-collaboration-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const product = join(temp, 'product');
buildWorkspace(product);
const api = name => import(pathToFileURL(join(product, 'kit', 'api', name + '.mjs')));
const { assemble } = await api('workspace');
const { conventionRevision, prepareConventionProposal } = await api('conventions');
const { assembleConventionCollaboration, conventionCombination, evaluateConventionTrial } = await api('convention-collaboration');
const runner = fileURLToPath(new URL('./fixtures/convention-collaboration.mjs', import.meta.url));

const identity = output => ({ family: 'library', role: 'read', output });
const literal = value => ({ from: 'literal', value });
const field = name => ({ from: 'field', name });
const copy = input => ({ op: 'copy', input });
const rule = (output, operation, scope = [{}]) => ({ conventionV: 1, identity: identity(output), scope, operation });
const expected = value => ({ state: 'value', value });
const observation = value => ({ state: 'known', value, evidence: ['source'] });
const primary = rule('primary', copy(field('result')));
const secondary = rule('secondary', copy(literal('loan')));
const revisedPrimary = rule('primary', { op: 'select', cases: [
  { when: [{ input: field('result'), values: ['loan'] }], value: literal('loan') },
], otherwise: field('result') });
const dependent = rule('secondary', copy({ from: 'rule', identity: primary.identity, revision: conventionRevision(primary) }));

function evidence(id, origin, path) {
  return { id, route: 'native', origin, at: { source: origin, snapshot: 'frozen-1', path, version: '1', digest: origin + '-1' } };
}

function sample(id, expectations, options = {}) {
  return { id, frame: {
    task: 'private-evaluator', site: id, unit: 'private-runtime', processing: 'processing-v1',
    fields: { result: observation('loan'), ...options.fields },
    context: options.context ?? {}, tables: options.tables ?? {},
    evidence: [evidence('source', 'private-observed-root', 'private-observation-do-not-share')],
  }, checks: Object.entries(expectations).map(([output, expected]) =>
    ({ id: output, identity: identity(output), expected, evidence: ['criterion'] })) };
}

function scenario(name, rules, cases) {
  const root = join(temp, name);
  for (const dir of ['integration', 'evaluation', 'a', 'b', 'source-a', 'source-b']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const domain of ['a', 'b', 'evaluation']) {
    const dir = join(root, domain);
    cpSync(join(product, 'kit'), join(dir, 'kit'), { recursive: true });
    if (domain === 'evaluation') continue;
    const source = join(root, 'source-' + domain);
    writeFileSync(join(source, 'origin.md'), '# 合成借阅手册\n\n持证可办理借阅。\n');
    const initialized = assemble(dir, { version: 'collaboration-fixture' })(['init', '--config-file', '-', '--apply'], JSON.stringify({
      format: 1, sources: [{ id: 'test', kind: 'directory', root: source }],
    }));
    assert.equal(initialized.result, 'applied');
  }
  const policy = { target: 'review', scope: 'pilot', authorization: 'auth-1', evaluator: 'independent',
    criteria: 'readers-policy-1', samples: 'sealed-cases-1' };
  const initial = { revision: 'ref:initial',
    composition: { assembly: 'framework-build', processing: 'processing-v1', rules, guidance: [] } };
  const frozen = { policy, cases, criterionEvidence: [evidence('criterion', 'private-criterion-root', 'private-independent-oracle')] };
  write(join(root, 'evaluation', 'frozen.json'), frozen);
  const store = state(root);
  store.put('policy', policy);
  store.put('head', initial);
  store.put('permissions', { workspaces: ['a', 'b'], merge: ['a', 'b'] });
  store.close();
  return { root, initial, policy };
}

function setPolicy(root, changes, material = {}) {
  const store = state(root);
  const policy = { ...store.get('policy'), ...changes };
  store.put('policy', policy);
  store.close();
  const path = join(root, 'evaluation', 'frozen.json');
  write(path, { ...read(path), ...material, policy });
}

function author(root, workspace, proposed, previous = null, options = {}) {
  const evidenceId = 'draft-private-' + workspace;
  const before = previous && conventionRevision(previous);
  const proposal = prepareConventionProposal({
    workspace, task: 'task-' + workspace, actor: 'author-' + workspace, scope: 'local',
    processing: 'processing-v1', before, evidence: [evidence(evidenceId, 'draft-root', 'private-workspace-file')],
  }, {
    conventionV: 1, question: 'How is the pending loan selected?', before, rule: proposed,
    premises: ['Read the permitted declaration.'], expected: 'private author expectation',
    limits: [], preserved: ['retained hold'], counterexamples: ['search with an invalid ticket'],
    evidence: [{ purpose: 'support', reference: evidenceId }], recheck: ['local loan'],
  });
  write(join(root, workspace, 'pinned-proposal.json'),
    { proposal, previous, share: !options.private, change: options.change });
  return proposal.revision;
}

function query(root, workspace, action, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runner, root, workspace, action], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.setEncoding('utf8').on('data', text => output += text);
    child.stderr.setEncoding('utf8').on('data', text => errors += text);
    child.on('error', reject);
    child.on('close', code => {
      try {
        if (options.lose && code === 74) return resolve({ lost: true });
        assert.equal(code, 0, errors + output);
        resolve(JSON.parse(output));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify({ args, options }));
  });
}

async function call(root, workspace, action, ...args) {
  const response = await query(root, workspace, action, args);
  assert.ok(!response.error, JSON.stringify(response));
  return response.result;
}

async function offer(root, workspace, proposed, previous) {
  const { id } = await call(root, workspace, 'submit', author(root, workspace, proposed, previous));
  return { id, ...await call(root, workspace, 'plan', id) };
}

function get(root, key) {
  const store = state(root);
  try { return store.get(key); } finally { store.close(); }
}

function privateReport(root, trial) {
  const store = evaluatorState(root);
  try { return store.get(trial).report; } finally { store.close(); }
}

test('the public build includes the collaboration declarations only in the workspace role', () => {
  assert.ok(existsSync(join(product, 'kit/api/convention-collaboration.d.mts')));
  const access = join(temp, 'access');
  compile(access, { edition: 'standard', role: 'access' });
  assert.ok(!existsSync(join(access, 'kit/api/convention-collaboration.mjs')));
  assert.throws(() => assembleConventionCollaboration({ collaborationV: 2 }), { result: 'invalid_arguments' });
});

test('independent W retain separate provenance, recover lost receipts, and add a non-executing guide', async () => {
  const unrelated = rule('unread-detail', copy(field('unavailable')));
  const { root, initial } = scenario('recover', [primary, secondary, unrelated], [sample('preserve', { primary: expected('loan') })]);
  const change = { kind: 'guidance', proposed: { question: '查借阅登记', scope: [{}],
    materials: ['登记原文'], counterexamples: ['取不到配置'] } };
  const a = author(root, 'a', primary, null, { change });
  const b = author(root, 'b', primary, null, { change });
  assert.deepEqual(await query(root, 'a', 'submit', [a], { lose: 'submit' }), { lost: true });
  const [first, second] = await Promise.all([call(root, 'a', 'submit', a), call(root, 'b', 'submit', b)]);
  assert.notEqual(first.id, second.id);
  assert.equal(first.topic, second.topic);
  assert.equal(get(root, 'proposal:' + second.id).proposal.workspace, 'b');
  const shared = JSON.stringify(get(root, 'proposal:' + first.id));
  assert.ok(shared.includes('approved:'));
  assert.doesNotMatch(shared, /private|criterion/);
  const { comparison, trial } = await call(root, 'a', 'plan', first.id);
  assert.equal(comparison.disposition, 'append');
  assert.equal(trial.candidate.rules.length, initial.composition.rules.length);
  assert.equal(trial.candidate.guidance.length, 1);
  assert.deepEqual(await call(root, 'a', 'merge', first.id, trial.id), { status: 'needs_review' });
  assert.deepEqual(await query(root, 'a', 'trial', [first.id, trial.id], { lose: 'trial' }), { lost: true });
  const actual = await call(root, 'a', 'trial', first.id, trial.id);
  assert.equal(actual.verdict, 'supported');
  assert.deepEqual(Object.keys(actual).sort(), ['reference', 'trial', 'verdict']);
  assert.deepEqual(get(root, 'head'), initial);
  const preserved = privateReport(root, trial.id).cases[0];
  assert.equal(preserved.checks[0].change, 'preserved');
  assert.equal(preserved.candidate.groups.find(group => group.identity.output === 'secondary').state, 'value');
  assert.equal(preserved.candidate.groups.find(group => group.identity.output === 'unread-detail').state, 'needs_more');
  assert.deepEqual(await query(root, 'a', 'merge', [first.id, trial.id], { lose: 'merge' }), { lost: true });
  const merged = await call(root, 'a', 'merge', first.id, trial.id);
  assert.equal(merged.status, 'merged');
  assert.equal(get(root, 'head').revision, merged.receipt.revision);
  assert.equal((await call(root, 'b', 'plan', second.id)).comparison.disposition, 'reuse');
  const eligible = await call(root, 'a', 'qualify', merged.receipt.revision);
  assert.equal(eligible.status, 'eligible');
  assert.equal(conventionCombination(eligible.record.formal.composition), trial.binding.candidate);
  const key = 'formal:' + merged.receipt.revision;
  const store = state(root);
  const recorded = store.get(key);
  store.put(key, { ...recorded, formal: { ...recorded.formal, composition: initial.composition } });
  try {
    assert.deepEqual(await call(root, 'a', 'qualify', merged.receipt.revision), { status: 'unavailable' });
  } finally {
    store.put(key, recorded);
    store.close();
  }
  setPolicy(root, { authorization: 'auth-2', scope: 'pilot-narrowed' });
  assert.deepEqual(await call(root, 'a', 'qualify', merged.receipt.revision), { status: 'unavailable' });
  const secret = author(root, 'b', primary, null, { private: true });
  assert.deepEqual(await query(root, 'b', 'submit', [secret]), { error: 'out_of_scope' });
});

for (const first of ['a', 'b']) test('full recomputation catches separately reviewed changes after ' + first + ' merges first', async () => {
  const { root } = scenario('order-' + first, [primary, secondary],
    [sample('ordinary', { primary: expected('loan'), secondary: expected('loan') })]);
  const plans = {
    a: await offer(root, 'a', revisedPrimary, primary),
    b: await offer(root, 'b', dependent, secondary),
  };
  for (const who of ['a', 'b']) {
    const { id, trial } = plans[who];
    assert.equal((await call(root, who, 'trial', id, trial.id)).verdict, 'supported');
  }
  const other = first === 'a' ? 'b' : 'a';
  const winner = plans[first];
  const late = plans[other];
  const merged = await call(root, first, 'merge', winner.id, winner.trial.id);
  assert.equal(merged.status, 'merged');
  assert.deepEqual(await query(root, other, 'merge', [late.id, late.trial.id]), { error: 'stale_input' });
  const plan = await call(root, other, 'plan', late.id);
  assert.equal(plan.trial.binding.base, merged.receipt.revision);
  assert.notEqual(plan.trial.id, late.trial.id);
  assert.equal((await call(root, other, 'trial', late.id, plan.trial.id)).verdict, 'counterexample');
  const record = privateReport(root, plan.trial.id).cases[0];
  assert.deepEqual(record.checks.find(row => row.id === 'secondary').candidate, { state: 'needs_more' });
  assert.equal(record.firstDifference, 'secondary');
  assert.deepEqual(await call(root, other, 'merge', late.id, plan.trial.id), { status: 'needs_review' });
  assert.equal(get(root, 'head').revision, merged.receipt.revision);
});

test('two concurrent merges compare-and-set the same formal ref exactly once', async () => {
  const { root } = scenario('simultaneous', [primary, secondary],
    [sample('ordinary', { primary: expected('loan'), secondary: expected('loan') })]);
  const a = await offer(root, 'a', revisedPrimary, primary);
  const b = await offer(root, 'b', dependent, secondary);
  await call(root, 'a', 'trial', a.id, a.trial.id);
  await call(root, 'b', 'trial', b.id, b.trial.id);
  const attempts = await Promise.all([
    query(root, 'a', 'merge', [a.id, a.trial.id], { barrier: true }),
    query(root, 'b', 'merge', [b.id, b.trial.id], { barrier: true }),
  ]);
  assert.deepEqual(attempts.map(row => row.result?.status ?? row.error).sort(), ['merged', 'stale_input']);
  assert.equal(get(root, 'head').revision, attempts.find(row => row.result).result.receipt.revision);
});

test('a frozen checklist cannot hide an unlisted predecessor loss', async () => {
  const { root, initial } = scenario('unlisted-predecessor', [primary, dependent],
    [sample('ordinary', { primary: expected('loan') })]);
  const { id, trial } = await offer(root, 'a', revisedPrimary, primary);
  assert.equal((await call(root, 'a', 'trial', id, trial.id)).verdict, 'unknown');
  const record = privateReport(root, trial.id).cases[0];
  assert.equal(record.checks[0].change, 'preserved');
  assert.equal(record.baseline.groups.find(group => group.identity.output === 'secondary').state, 'value');
  assert.equal(record.candidate.groups.find(group => group.identity.output === 'secondary').state, 'needs_more');
  assert.deepEqual(record.unverified, [identity('secondary')]);
  assert.equal(record.firstDifference, 'secondary');
  assert.deepEqual(await call(root, 'a', 'merge', id, trial.id), { status: 'needs_review' });
  assert.deepEqual(get(root, 'head'), initial);
});

test('untriggered, unchecked and partly covered scope cannot qualify', async () => {
  const open = { context: { region: observation('open') } };
  const closed = { context: { region: observation('closed') } };
  const primaryWithRegion = rule('primary', primary.operation, [{ region: { kind: 'irrelevant' } }]);
  const key = (...values) => rule('key', copy(literal('ticket')), [{ region: { kind: 'members', values } }]);
  const { root } = scenario('unproven-scope', [primaryWithRegion], [
    sample('missing-config', { primary: expected('loan') }),
    sample('outside', { primary: expected('loan') }, closed),
  ]);
  let proposed = await offer(root, 'a', key('open'));
  const tryUnknown = async () => {
    const { id, trial } = proposed;
    assert.equal((await call(root, 'a', 'trial', id, trial.id)).verdict, 'unknown');
    assert.deepEqual(await call(root, 'a', 'merge', id, trial.id), { status: 'needs_review' });
    return privateReport(root, trial.id);
  };
  const missing = await tryUnknown();
  const actual = report => report.cases.map(row => row.candidate.groups.find(group => group.identity.output === 'key').state);
  assert.deepEqual(actual(missing), ['needs_more', 'outside']);
  assert.deepEqual(missing.unverifiedScopes[0].witnessed, []);

  setPolicy(root, { samples: 'unchecked-case' }, { cases: [sample('unchecked', { primary: expected('loan') }, open)] });
  proposed = { id: proposed.id, ...await call(root, 'a', 'plan', proposed.id) };
  // The control reaches the exact rule, but its result is outside the independent checklist.
  assert.equal((await call(root, 'a', 'trial', proposed.id, proposed.trial.id)).verdict, 'counterexample');
  assert.deepEqual(privateReport(root, proposed.trial.id).unverifiedScopes[0].witnessed, []);
  assert.deepEqual(await call(root, 'a', 'merge', proposed.id, proposed.trial.id), { status: 'needs_review' });

  setPolicy(root, { samples: 'open-verified' }, { cases: [
    sample('open', { primary: expected('loan'), key: expected('ticket') }, open),
    sample('missing-config', { primary: expected('loan'), key: { state: 'needs_more' } }),
  ] });
  const narrow = await call(root, 'a', 'plan', proposed.id);
  assert.equal((await call(root, 'a', 'trial', proposed.id, narrow.trial.id)).verdict, 'supported');
  assert.equal((await call(root, 'a', 'merge', proposed.id, narrow.trial.id)).status, 'merged');

  proposed = await offer(root, 'a', key('pilot'));
  const untouchedPeer = await tryUnknown();
  assert.equal(untouchedPeer.cases[0].checks.find(check => check.id === 'key').change, 'preserved');
  assert.deepEqual(untouchedPeer.unverifiedScopes[0].required, key('pilot').scope);
  assert.deepEqual(untouchedPeer.unverifiedScopes[0].witnessed, []);

  proposed = await offer(root, 'a', key('open', 'pilot'), key('open'));
  const widened = await tryUnknown();
  assert.deepEqual(widened.unverifiedScopes[0].witnessed, key('open').scope);
  assert.deepEqual(widened.unverifiedScopes[0].required, key('open', 'pilot').scope);

  setPolicy(root, { samples: 'open-and-pilot-verified' }, { cases: [
    sample('open', { primary: expected('loan'), key: expected('ticket') }, open),
    sample('pilot', { primary: expected('loan'), key: expected('ticket') },
      { context: { region: observation('pilot') } }),
  ] });
  const verified = await call(root, 'a', 'plan', proposed.id);
  assert.equal((await call(root, 'a', 'trial', proposed.id, verified.trial.id)).verdict, 'supported');
});

test('semantic three-way reports the actual conflicting intersection across condition groups', async () => {
  const members = (...values) => ({ kind: 'members', values });
  const branch = (value, ...channels) => rule('primary', copy(literal(value)), [{ channel: members(...channels) }]);
  const base = branch('older', 'desk');
  const desk = { context: { channel: observation('desk') } };
  const { root } = scenario('overlap', [base], [
    sample('desk', { primary: expected('loan') }, desk),
    sample('common', { primary: expected('loan') }, { context: { channel: observation('common') } }),
  ]);
  const a = await offer(root, 'a', branch('loan', 'desk', 'common'), base);
  const b = await offer(root, 'b', branch('return', 'desk', 'common', 'hall'), base);
  assert.equal((await call(root, 'a', 'trial', a.id, a.trial.id)).verdict, 'supported');
  const applied = await call(root, 'a', 'merge', a.id, a.trial.id);
  const late = await call(root, 'b', 'plan', b.id);
  assert.equal(late.trial, undefined);
  assert.equal(late.comparison.changes[0].disposition, 'conflict');
  assert.deepEqual(late.comparison.changes[0].difference.scope.intersection, [{ channel: members('common', 'desk') }]);
  assert.equal(get(root, 'head').revision, applied.receipt.revision);
});

test('frozen goals catch a missing group and report absence, nonmatches and uncertainty separately', async () => {
  const source = id => evidence(id, 'policy-catalog', 'registrations');
  const lookup = rule('handler', { op: 'lookup', key: literal(['missing']), table: 'requests' },
    [{ region: { kind: 'irrelevant' } }]);
  const key = rule('key', { op: 'lookup', key: literal(['loan']), table: 'requests' },
    [{ region: { kind: 'members', values: ['open'] } }]);
  const ordinary = sample('ordinary', { handler: { state: 'unmatched' }, key: expected('case-1'),
    companion: expected('joint-application') }, { context: { region: observation('open') }, tables: { requests: {
    coverage: { state: 'known', value: 'complete', evidence: ['catalog'] },
    rows: [{ id: 'first', key: ['loan'], value: 'case-1', evidence: ['catalog'] }],
  } } });
  ordinary.frame.evidence.push(source('catalog'));
  const restricted = sample('restricted', { handler: { state: 'needs_more' },
    key: { state: 'outside' } }, { context: { region: observation('closed') } });
  const { root } = scenario('independent-inventory', [lookup], [ordinary, restricted]);
  const candidate = await offer(root, 'a', key);
  assert.equal((await call(root, 'a', 'trial', candidate.id, candidate.trial.id)).verdict, 'counterexample');
  const report = privateReport(root, candidate.trial.id);
  const checks = Object.fromEntries(report.cases[0].checks.map(row => [row.id, row]));
  assert.equal(checks.handler.candidate.state, 'unmatched');
  assert.equal(checks.key.change, 'recovered');
  assert.equal(checks.companion.baseline.state, 'absent');
  assert.equal(checks.companion.candidate.state, 'absent');
  assert.equal(checks.companion.change, 'miss');
  assert.equal(report.cases[1].checks[0].candidate.state, 'needs_more');
  assert.equal((await call(root, 'a', 'merge', candidate.id, candidate.trial.id)).status, 'needs_review');
});

test('changed criteria and evidence require fresh observations and revoked permissions deny access', async () => {
  const cases = [sample('positive', { primary: expected('loan') }), sample('other', { primary: expected('loan') })];
  const { root } = scenario('revoked', [primary], cases);
  const proposed = await offer(root, 'a', revisedPrimary, primary);
  await assert.rejects(evaluateConventionTrial({ collaborationV: 1 }, {
    ...proposed.trial, candidate: { ...proposed.trial.candidate, rules: [] },
  }), { result: 'stale_input' });
  assert.equal((await call(root, 'a', 'trial', proposed.id, proposed.trial.id)).verdict, 'supported');
  setPolicy(root, { criteria: 'criteria-2' }, {
    criterionEvidence: [evidence('criterion', 'private-observed-root', 'derived-from-observations')],
  });
  assert.deepEqual(await query(root, 'a', 'merge', [proposed.id, proposed.trial.id]), { error: 'stale_input' });
  const changed = await call(root, 'a', 'plan', proposed.id);
  assert.equal((await call(root, 'a', 'trial', proposed.id, changed.trial.id)).verdict, 'unknown');
  assert.equal(privateReport(root, changed.trial.id).reason, 'unverified_independence');
  setPolicy(root, { authorization: 'auth-evidence-withdrawn' }, {
    unavailableAt: 'other', criterionEvidence: [evidence('criterion', 'private-criterion-root', 'private-independent-oracle')],
  });
  const withdrawn = await call(root, 'a', 'plan', proposed.id);
  assert.equal((await call(root, 'a', 'trial', proposed.id, withdrawn.trial.id)).verdict, 'unknown');
  const partial = privateReport(root, withdrawn.trial.id);
  assert.deepEqual(partial.gaps, [{ id: 'other', reason: 'material_unavailable' }]);
  assert.equal(partial.cases[0].checks[0].change, 'preserved');
  const db = state(root);
  db.put('permissions', { workspaces: ['b'], merge: ['b'] });
  db.close();
  assert.deepEqual(await query(root, 'a', 'plan', [proposed.id]), { error: 'out_of_scope' });
  assert.deepEqual(await query(root, 'a', 'merge', [proposed.id, proposed.trial.id]), { error: 'out_of_scope' });
});
