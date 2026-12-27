import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { declared, direct, guidance, installationFixture, redirected, runtime } from './fixtures/convention-installation.mjs';
import { managed, ports, product } from './fixtures/managed-workspace.mjs';

const base = mkdtempSync(join(process.env.KB_CONVENTION_TEST_TMP ?? tmpdir(), 'kb-managed-workspace-'));
after(() => rmSync(base, { recursive: true, force: true }));
const archive = packageWorkspace(base);
const worker = fileURLToPath(new URL('./fixtures/managed-workspace.mjs', import.meta.url));
const build = ['build', '--source', 'catalog', '--goal-file', '-'];
const goal = 'Check installed dispatch from registered material';
const group = (result, output) => result.baseline.groups.find(row => row.identity.output === output);

test('installed R is fixed to actual W tasks, replayed in another process and rechecked before adoption', async t => {
  const root = join(base, 'workspace');
  const source = join(base, 'source');
  const knowledge = join(base, 'knowledge');
  for (const dir of [root, source, knowledge]) mkdirSync(dir);
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', root]);
  for (const repo of [source, knowledge]) execFileSync('git', ['-c', 'init.templateDir=', 'init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(source, 'register.flow'), 'pilot local\nManual checks remain available.\nreturn local\n');
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '--', 'register.flow'], { cwd: source });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-qm', 'seal synthetic source'], { cwd: source });
  const api = await product(root);
  const legacy = api.assemble(root, ports);
  const config = {
    format: 1, sources: [{ id: 'catalog', kind: 'git', root: '../source' }],
    knowledge: { id: 'shared', root: '../knowledge', ref: 'refs/heads/main' },
  };
  assert.equal(legacy(['init', '--config-file', '-', '--apply'], JSON.stringify(config)).result, 'applied');
  const legacyTask = legacy(build, goal);
  const state = join(base, 'installation.sqlite');
  const environment = { ...runtime, processing: legacyTask.processing };
  const fixture = installationFixture(state, api, environment);
  t.after(fixture.db.close);
  const { installation, workspace } = managed(api, root, fixture, { tryRead: {
    reader: () => ({ actor: 'separate-synthetic-reader', scope: 'dispatch-candidate', disclose: () => true }),
  } });

  function reconnect(operation, ...args) {
    const call = spawnSync(process.execPath, [worker], { cwd: source, encoding: 'utf8',
      input: JSON.stringify({ root, state, environment, operation, args }), timeout: 30_000 });
    assert.ifError(call.error);
    assert.equal(call.status, 0, call.stderr);
    return JSON.parse(call.stdout);
  }

  async function activate(name, rules) {
    await fixture.stage(name, rules);
    fixture.approve(name, { kind: 'activate', artifact: name });
    assert.equal((await installation.trial(name)).receipt.verdict, 'supported');
    const switchResult = await installation.apply(name);
    assert.equal(switchResult.status, 'confirmed');
    return switchResult.receipt.after.active;
  }

  async function registered(task) {
    const item = task.items.find(row => row.investigation?.kind === 'observation').item;
    const read = await workspace.run(['read', task.task, '--item', item, '--source', 'catalog', '--path', 'register.flow',
      '--lines', '1-3', '--independent']);
    const selection = { task: task.task, item };
    const catalog = await workspace.conventions.catalog(selection);
    const site = catalog.sites.find(row => row.route === 'managed' && row.local.fact.kind === 'registration');
    assert.ok(site, JSON.stringify({ catalog, local: task.localObservations, read: read.result }));
    return { selection: { ...selection, site: site.id }, read, input: catalog.pin.input };
  }

  const r0 = await activate('r0', [declared, direct]);
  assert.equal((await workspace.run(['resume', legacyTask.task])).convention.status, 'raw');
  await t.test('a newer raw revision supersedes a patch prepared through the synchronous entry', async () => {
    const { selection, read, input } = await registered(legacyTask);
    const command = ['submit', legacyTask.task, '--item', selection.item, '--file', '-'];
    const body = { workspace: legacyTask.workspace, task: legacyTask.task, item: selection.item, input, revision: 0,
      claims: [{ subject: 'manual-check', kind: 'document', scope: 'reviewed route', text: 'Manual checks remain available.',
        evidence: [read.evidence] }] };
    assert.equal(legacy(command, JSON.stringify(body)).revision, 1);
    const first = legacy(['prepare', legacyTask.task]);
    assert.equal((await workspace.beforeMerge(legacyTask.task, first.key)).key, first.key);
    assert.equal(legacy(command, JSON.stringify({ ...body, revision: 1, unknown: ['Confirm who performs the check.'] })).revision, 2);
    await assert.rejects(workspace.beforeMerge(legacyTask.task, first.key), { result: 'stale_input' });
    const revised = legacy(['prepare', legacyTask.task]);
    assert.equal(revised.patch, first.patch);
    assert.notEqual(revised.key, first.key);
    assert.equal((await workspace.beforeMerge(legacyTask.task, revised.key)).key, revised.key);
  });
  const old = await workspace.run(build, goal);
  assert.equal(old.processing, environment.processing);
  const first = await registered(old);
  const { item } = first.selection;
  const rawPass = ['resume', old.task, '--item', item, '--independent'];
  const independent = await workspace.run(rawPass);
  assert.equal(independent.next.question, goal);
  assert.equal(independent.convention, undefined);
  assert.equal(independent.localObservations, undefined);
  assert.ok(!JSON.stringify(independent).includes(guidance.question));
  const diagnosed = await workspace.investigate(first.selection, first.input);
  assert.equal(diagnosed.baseline.installation, r0);
  assert.equal(group(diagnosed, 'declared').value, 'local');
  assert.equal(group(diagnosed, 'effective').state, 'outside');
  assert.deepEqual((await workspace.guidance(first.selection, first.input)).guidance, [guidance]);

  const use = { receipt: diagnosed.revision, output: declared.identity };
  const scopeUse = { receipt: diagnosed.revision, output: direct.identity };
  const document = { subject: 'manual-check', kind: 'document', scope: 'reviewed route', text: 'Manual checks remain available.',
    evidence: [first.read.evidence] };
  const object = (subject, type) => ({ ...document, form: 'object', kind: 'implementation', subject, text: subject,
    detail: { type, name: subject, identity: { namespace: 'synthetic-routing', key: subject, period: '1' } } });
  const localExit = { id: 'local-return', by: 'read', kind: 'exit', entry: 'dispatch', returns: 'local',
    did: [], line: 3, evidence: [first.read.evidence] };
  const rule = { ...document, form: 'rule', kind: 'implementation', subject: 'dispatch-rule', text: 'The registry declares local dispatch.',
    detail: { controls: 'routing', applies_to: 'pilot-route', stateless: 'Dispatch uses the declared lane.',
      branches: [{ id: 'route', exit: localExit.id, when: {},
        effect: { state: 'unchanged', returns: 'local', sends: [] }, evidence: [first.read.evidence] }] } };
  const request = {
    workspace: old.workspace, task: old.task, item, input: first.input, revision: 0, conventionUses: [use, scopeUse],
    inventory: [localExit], claims: [object('routing', 'Capability'), object('pilot-route', 'Scenario'), document, rule],
  };
  const submit = ['submit', old.task, '--item', item, '--file', '-'];
  assert.throws(() => legacy(submit, JSON.stringify(request)), { result: 'stale_input' });
  const bad = { ...request, conventionUses: [{ ...use, receipt: '1'.repeat(64) }] };
  await assert.rejects(workspace.run(submit, JSON.stringify(bad)), { result: 'stale_input' });
  assert.equal((await workspace.run(submit, JSON.stringify(request))).revision, 1);
  const prepared = await workspace.run(['prepare', old.task]);
  assert.equal(prepared.result, 'prepared');
  assert.deepEqual(prepared.conventionUses, [{ ...use, item }, { ...scopeUse, item }]);
  assert.ok(!readFileSync(join(root, prepared.patch), 'utf8').includes(use.receipt));
  assert.equal((await workspace.beforeMerge(old.task, prepared.key)).key, prepared.key);
  assert.throws(() => legacy(['prepare', old.task]), { result: 'stale_input' });
  await t.test('write readback matches immediate recovery at the committed convention revision', async () => {
    const target = await workspace.run(build, goal);
    const basis = await registered(target);
    const analyzed = await workspace.investigate(basis.selection, basis.input);
    const writeItem = basis.selection.item;
    const candidate = { workspace: target.workspace, task: target.task, item: writeItem, input: basis.input, revision: 0,
      conventionUses: [{ receipt: analyzed.revision, output: declared.identity }],
      claims: [{ ...document, evidence: [basis.read.evidence] }] };
    const submitted = await workspace.run(['submit', target.task, '--item', writeItem, '--file', '-'], JSON.stringify(candidate));
    assert.equal(submitted.revision, 1);

    const write = async (request, text) => {
      const { writeRevision } = await workspace.run(['review', target.task, '--summary']);
      return workspace.write(target.task, { request, at: writeRevision, mode: 'apply',
        intents: [{ id: 'note', item: writeItem, op: 'note', text }] });
    };
    const first = await write('effective-on-save', 'Confirm the handover time.');
    assert.equal(first.groups[0].steps[0].revision, 2);
    assert.equal(first.continuable, true, JSON.stringify(first.gaps));
    const immediately = await workspace.recoverWrite(target.task, first.request);
    assert.equal(immediately.continuable, first.continuable);
    assert.deepEqual(immediately.items, first.items);
    assert.deepEqual(immediately.gaps, first.gaps);

    // The installation stops serving R after the next write changes the real task revision.
    const liveRead = fixture.port.read;
    fixture.port.read = (...args) => legacy(['resume', target.task, '--item', writeItem]).next.revision === 3
      ? undefined : liveRead(...args);
    try {
      const afterLoss = await write('offline-after-save', 'Confirm the alternate handover.');
      assert.equal(afterLoss.groups[0].steps[0].revision, 3);
      assert.equal(afterLoss.result, 'saved');
      assert.equal(afterLoss.continuable, false);
      assert.ok(afterLoss.gaps.some(gap => gap.includes('技术约定')));
      const recovered = await workspace.recoverWrite(target.task, afterLoss.request);
      assert.deepEqual(recovered.items, afterLoss.items);
      assert.deepEqual(recovered.gaps, afterLoss.gaps);
      assert.equal(recovered.continuable, false);
    } finally {
      fixture.port.read = liveRead;
    }
  });
  fixture.db.put('withhold-evidence', true);
  const restrictedEvidence = await workspace.investigate(first.selection, first.input);
  assert.equal(group(restrictedEvidence, 'declared').state, 'needs_more');
  assert.ok(restrictedEvidence.questions.some(question => question.output.output === 'declared'));
  await assert.rejects(workspace.beforeMerge(old.task, prepared.key), { result: 'stale_input' });
  fixture.db.put('withhold-evidence', false);

  fixture.usePilotCases();
  const r1 = await activate('r1', [declared, redirected('partner')]);
  const newer = await workspace.run(build, goal);
  const second = await registered(newer);
  const current = await workspace.investigate(second.selection, second.input);
  assert.equal(current.baseline.installation, r1);
  assert.equal(group(current, 'effective').value, 'partner');
  const ordinaryUse = { receipt: current.revision, output: declared.identity };
  const ordinarySubmit = ['submit', newer.task, '--item', second.selection.item, '--file', '-'];
  const ordinaryClaim = { ...document, text: 'A supervisor must approve each dispatch.', evidence: [second.read.evidence] };
  const ordinary = { workspace: newer.workspace, task: newer.task, item: second.selection.item, revision: 0,
    input: second.input, claims: [ordinaryClaim], conventionUses: [ordinaryUse] };
  assert.equal((await workspace.run(ordinarySubmit, JSON.stringify(ordinary))).revision, 1);
  assert.equal(reconnect('run', ['resume', old.task, '--item', item]).result.convention.pin, r0);
  assert.equal(reconnect('verifyUse', first.selection, use).result.installation, r0);
  assert.equal(reconnect('verifyUse', second.selection, use).error, 'stale_input');
  const changedProcessor = managed(api, root, fixture, { version: 'changed-extension' }).workspace;
  assert.equal((await changedProcessor.run(['resume', old.task, '--item', item])).convention.reason, 'recheck');

  fixture.db.put('offline', true);
  assert.equal(reconnect('run', ['resume', old.task, '--item', item]).result.convention.reason, 'offline');
  assert.equal(reconnect('beforeMerge', old.task, prepared.key).error, 'stale_input');
  assert.equal(reconnect('run', rawPass).result.result, 'waiting_for_analysis');
  fixture.db.put('offline', false);
  fixture.approve('withdraw', { kind: 'limit', rules: [api.conventionRevision(declared)], guidance: [] });
  assert.equal((await installation.apply('withdraw')).status, 'confirmed');
  const resumed = reconnect('run', ['resume', old.task, '--item', item]).result;
  assert.equal(resumed.convention.status, 'limited');
  assert.deepEqual(resumed.conventionRecheck, [{ ...use, item }]);
  const remaining = { receipt: current.revision, output: group(current, 'effective').identity };
  assert.equal(reconnect('verifyUse', second.selection, remaining).result.group.value, 'partner');
  await t.test('withdrawal of an ordinary claim’s convention use keeps the replacement claim only', async () => {
    const raw = await workspace.run(['read', newer.task, '--item', ordinary.item, '--source', 'catalog', '--path', 'register.flow',
      '--lines', '2-2', '--independent']);
    assert.equal(raw.content.trim(), document.text);
    const replacement = { ...ordinary, input: raw.input, revision: raw.revision,
      claims: [{ ...document, evidence: [raw.evidence] }], conventionUses: [],
      withdraw: [{ kind: 'convention', ...ordinaryUse, reason: 'The original line only registers an available manual check.',
        evidence: [raw.evidence] }] };
    assert.equal((await workspace.run(ordinarySubmit, JSON.stringify(replacement))).revision, 2);
    const view = () => workspace.run(['resume', newer.task, '--item', ordinary.item]);
    const recovered = await workspace.run(['prepare', newer.task]);
    assert.equal(recovered.result, 'prepared');
    assert.equal(recovered.conventionUses, undefined);
    const accepted = await workspace.beforeMerge(newer.task, recovered.key);
    const changes = [...recovered.changes.added, ...recovered.changes.modified];
    const patch = readFileSync(join(root, accepted.patch), 'utf8');
    assert.deepEqual({
      candidate: (await view()).candidate.claims.map(claim => claim.text),
      changes: changes.flatMap(change => (change.after.claims ?? []).map(claim => claim.text)),
      patch: [patch.includes(ordinaryClaim.text), patch.includes(document.text)],
    }, { candidate: [document.text], changes: [document.text], patch: [false, true] });

    const next = await view();
    const later = { ...ordinary, input: next.next.input, revision: next.next.revision, conventionUses: [],
      claims: [{ ...document, text: 'Dispatch can be checked manually.', evidence: [raw.evidence] }] };
    assert.equal((await workspace.run(ordinarySubmit, JSON.stringify(later))).revision, 3);
    assert.deepEqual((await view()).candidate.claims, later.claims);
  });
  assert.equal(reconnect('run', ['prepare', old.task]).error, 'stale_input');
  assert.equal(reconnect('run', submit, JSON.stringify(request)).error, 'stale_input');
  assert.equal(reconnect('beforeMerge', old.task, prepared.key).error, 'stale_input');

  const rawRead = await workspace.run(['read', old.task, '--item', item, '--source', 'catalog', '--path', 'register.flow',
    '--lines', '2-3', '--independent']);
  assert.match(rawRead.content, /return local/);
  const reread = { ...rule, text: 'The original return line fixes local dispatch.', evidence: [rawRead.evidence],
    detail: { ...rule.detail, branches: [{ ...rule.detail.branches[0], evidence: [rawRead.evidence] }] } };
  const amend = { workspace: old.workspace, task: old.task, item, input: rawRead.input,
    revision: rawRead.revision, conventionUses: [], claims: [reread] };
  assert.equal((await workspace.run(submit, JSON.stringify(amend))).revision, 2);
  await assert.rejects(workspace.run(['prepare', old.task]), { result: 'stale_input' });
  const drop = { kind: 'convention', ...use, reason: 'Rechecked the return in the original registry.', evidence: [rawRead.evidence] };
  const replace = withdraw => workspace.run(submit, JSON.stringify({ ...amend, revision: 2, withdraw: [withdraw] }));
  await assert.rejects(replace({ ...drop, output: { ...use.output, output: 'unreferenced' } }), { result: 'invalid_arguments' });
  await assert.rejects(replace({ ...drop, receipt: current.revision }), { result: 'invalid_arguments' });
  await assert.rejects(replace({ ...drop, reason: '' }), { result: 'invalid_arguments' });
  await assert.rejects(replace({ ...drop, evidence: [] }), { result: 'invalid_arguments' });
  await assert.rejects(replace({ ...drop, evidence: [second.read.evidence] }), { result: 'invalid_arguments' });
  await assert.rejects(replace({ ...drop, evidence: old.localObservations[0].evidence }), { result: 'invalid_arguments' });
  assert.equal((await replace(drop)).revision, 3);
  await assert.rejects(workspace.run(submit, JSON.stringify({ ...amend, revision: 3, withdraw: [drop] })),
    { result: 'invalid_arguments' });
  const retained = await workspace.run(['prepare', old.task]);
  assert.equal(retained.result, 'prepared');
  assert.deepEqual(retained.conventionUses, [{ ...scopeUse, item }]);
  assert.equal((await workspace.beforeMerge(old.task, retained.key)).key, retained.key);

  const question = { id: 'dispatch', question: 'How is routing handled?', role: 'operator', purpose: 'explain' };
  const reader = workspace.bindTryRead({ task: old.task, session: 'dispatch-practice', questions: [question] });
  const opened = await reader.run({ op: 'ask', requestId: 'dispatch-question', questions: [question] });
  assert.ok(opened.revision, JSON.stringify(opened));
  const readCandidate = { op: 'read', requestId: 'read-dispatch', revision: opened.revision, questionId: question.id,
    query: { op: 'resolve', names: ['routing'] } };
  assert.ok((await reader.run(readCandidate)).results[0].items.length);
  async function rejectsOldRead() {
    const response = await reader.run(readCandidate);
    assert.equal(response.status, 'stale_input');
    assert.equal(response.revision, null);
    assert.ok(response.results.every(result => result.items === undefined));
  }

  fixture.approve('unrecoverable', { kind: 'recover', fallback: r0 });
  assert.equal((await installation.apply('unrecoverable')).receipt.effect.kind, 'disable');
  assert.equal((await installation.apply('r1')).status, 'historical');
  assert.equal(reconnect('run', ['resume', old.task, '--item', item]).result.convention.status, 'raw');
  await rejectsOldRead();
  const summaryAfterStop = await workspace.run(['review', old.task, '--summary']);
  const blocked = await workspace.write(old.task, { request: 'still-dependent', at: summaryAfterStop.writeRevision, mode: 'apply',
    intents: [{ id: 'note', op: 'note', item, text: 'Check a handover before changing dispatch.' }] });
  assert.equal(blocked.items[0].status, 'stale_input');
  await assert.rejects(workspace.verifyUse(first.selection, scopeUse), { result: 'stale_input' });
  const originalAfterStop = await workspace.run(['read', old.task, '--item', item, '--source', 'catalog', '--path', 'register.flow',
    '--lines', '2-3', '--independent']);
  assert.match(originalAfterStop.content, /return local/);
  const rawCandidate = { ...amend, input: originalAfterStop.input, revision: originalAfterStop.revision,
    withdraw: [{ ...drop, ...scopeUse, evidence: [originalAfterStop.evidence] }] };
  assert.equal((await workspace.run(submit, JSON.stringify(rawCandidate))).revision, 4);
  const fromRaw = await workspace.run(['prepare', old.task]);
  assert.equal(fromRaw.result, 'prepared');
  assert.equal(fromRaw.conventionUses, undefined);
  assert.match(readFileSync(join(root, fromRaw.patch), 'utf8'), /Manual checks remain available/);
  assert.equal((await workspace.beforeMerge(old.task, fromRaw.key)).key, fromRaw.key);
  const later = { ...amend, revision: 4, unknown: ['Confirm an independent review of the manual check.'] };
  assert.equal((await workspace.run(submit, JSON.stringify(later))).revision, 5);
  await assert.rejects(workspace.beforeMerge(old.task, fromRaw.key), { result: 'stale_input' });
  const latest = await workspace.run(['prepare', old.task]);
  assert.equal(latest.patch, fromRaw.patch);
  assert.notEqual(latest.key, fromRaw.key);
  assert.equal((await workspace.beforeMerge(old.task, latest.key)).key, latest.key);

  const summary = await workspace.run(['review', old.task, '--summary']);
  assert.ok(summary.writeReferences.some(reference => reference.kind === 'evidence'));
  assert.equal(summary.trial.state, 'unavailable');
  const draft = await workspace.run(['write', old.task, '--draft', '--item', item]);
  assert.equal(draft.at, summary.writeRevision);
  const note = 'The registry confirms that the dispatch returns local.';
  const written = await workspace.write(old.task, { request: 'raw-authoring', at: draft.at, mode: 'apply',
    intents: [{ id: 'note', op: 'note', item, text: note, basis: [originalAfterStop.evidence] }] });
  assert.equal(written.result, 'saved');
  assert.equal(written.continuable, true);
  const rawState = (await workspace.run(['resume', old.task, '--item', item])).candidate;
  assert.deepEqual(rawState.conventionUses, []);
  assert.ok(rawState.decisions.some(decision => decision.reason === note && decision.basis.includes(originalAfterStop.evidence)));
  await assert.rejects(workspace.verifyUse(first.selection, scopeUse), { result: 'stale_input' });
  await rejectsOldRead();
});
