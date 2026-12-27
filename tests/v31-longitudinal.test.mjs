import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packageAccess } from '../scripts/package-access.mjs';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { bindingAcceptance } from './fixtures/v31/evaluation/cases.mjs';
import { adoptBinding, independentCoverage } from './fixtures/v31/evaluation/formal-binding.mjs';
import { atProbe, managedRouting, routeIdentity, routeProposal, routingHost, routingPorts } from './fixtures/v31/evaluation/managed-routing.mjs';
import { publishBinding } from './fixtures/v31/evaluation/publish-binding.mjs';

const raw = new URL('./fixtures/v31/raw/', import.meta.url);
const group = result => result.groups.find(row => row.identity.output === routeIdentity.output);
const build = (run, sources = ['code', 'configuration']) => run(['build', '--goal-file', '-', ...sources.flatMap(source =>
  ['--source', source])], bindingAcceptance.goal);

test('v3.1 public acceptance connects installed routing, formal evidence, and authorized use', async t => {
  const parent = process.env.KB_V31_TEST_TMP ?? tmpdir();
  const base = realpathSync(mkdtempSync(join(realpathSync(parent), 'kb-v31-')));
  let closeIntegration;
  t.after(() => {
    closeIntegration?.();
    rmSync(base, { force: true, recursive: true, maxRetries: 3 });
  });
  const system32 = join(process.env.SystemRoot, 'System32');
  const [a, b, code, configuration, k, hooks, reader] = ['W-a', 'W-b', 'code', 'configuration', 'K', 'hooks', 'reader']
    .map(name => join(base, name));
  for (const path of [a, b, code, configuration, k, hooks, reader]) mkdirSync(path);
  const archive = packageWorkspace(join(base, 'workspace-package'));
  const readerArchive = packageAccess(join(base, 'access-package'));
  const tar = join(system32, 'tar.exe');
  for (const pack of [archive, readerArchive]) {
    const members = execFileSync(tar, ['-tf', pack], { encoding: 'utf8' });
    assert.doesNotMatch(members, /(?:^|\/)(?:fixtures|evaluation|tests)(?:\/|$)|(?:^|\/)probes\.json$/m);
  }
  for (const [pack, path] of [[archive, a], [archive, b], [readerArchive, reader]]) execFileSync(tar, ['-xf', pack, '-C', path]);
  const writerBuild = JSON.parse(readFileSync(join(a, 'kit', 'version.json'), 'utf8'));
  const readerBuild = JSON.parse(readFileSync(join(reader, 'release.json'), 'utf8'));
  assert.equal(readerBuild.source.fingerprint, writerBuild.source.fingerprint);
  const load = (root, name) => import(pathToFileURL(join(root, 'kit', name + '.mjs')).href);
  const app = await load(a, 'api/workspace');
  const { assembleWorkspaceConventions } = await load(a, 'api/convention-workspace');
  const { assembleManagedWorkspace } = await load(a, 'api/managed-workspace');
  const coverage = await load(a, 'api/source-coverage');
  const api = { ...await load(a, 'api/conventions'), ...await load(a, 'api/convention-collaboration'),
    ...await load(a, 'api/convention-installation') };

  for (const name of ['portal.mjs', 'registry.mjs', 'f2.mjs', 'probes.json']) copyFileSync(new URL(name, raw), join(code, name));
  copyFileSync(new URL('standard/settings.json', raw), join(configuration, 'settings.json'));
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(gitEnv, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
  const atGit = (cwd, ...args) => execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Synthetic Reviewer', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    ...args], { cwd, env: gitEnv, encoding: 'utf8' }).trimEnd();
  for (const root of [k, code, configuration]) atGit(root, 'init', '-q', '-b', 'main', '--template=' + hooks);
  function commitSource(root, description) {
    atGit(root, 'add', '--', '.');
    atGit(root, 'commit', '-qm', description);
    return atGit(root, 'rev-parse', 'HEAD');
  }
  const codeRevision = commitSource(code, 'Fixed reference source');
  const off = commitSource(configuration, 'Gray switch off');
  const knowledge = { id: 'binding-source', root: k, ref: 'refs/heads/main' };
  const runA = app.assemble(a, routingPorts);
  const runB = (await load(b, 'api/workspace')).assemble(b, routingPorts);
  for (const run of [runA, runB]) assert.equal(run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1,
    knowledge, sources: [{ id: 'code', kind: 'git', root: code }, { id: 'configuration', kind: 'git', root: configuration }],
  })).result, 'applied');

  const beforeA = build(runA);
  const beforeB = build(runB);
  assert.notEqual(beforeA.workspace, beforeB.workspace);
  assert.ok(beforeA.inventory.some(row => row.entry === 'open' || row.entry === 'Portal.open'), JSON.stringify(beforeA.inventory.filter(row => row.kind === 'entry')));
  const initial = assembleWorkspaceConventions(a, routingPorts, { conventionWorkspaceV: 1,
    grant: () => ({ actor: 'author-a', scope: 'public-trial' }) });
  const oldPin = await initial.catalog({ task: beforeA.task });
  const { host, bind, installation } = managedRouting(join(base, 'integration.sqlite'), api, oldPin.pin.processing);
  closeIntegration = host.db.close;
  let installed;
  const bindings = [a, b].map((root, index) => routingHost('author-' + index, () => installed, installation));
  const [authorA, authorB] = [a, b].map((root, index) => assembleWorkspaceConventions(root, routingPorts, bindings[index]));
  const pointA = await atProbe(authorA, beforeA, 'gray');
  const pointB = await atProbe(authorB, beforeB, 'ordinary');
  const proposalA = await authorA.prepare(pointA.selection, pointA.catalog.pin,
    routeProposal([{ purpose: 'support', reference: pointA.site.evidence }]));
  const proposalB = await authorB.prepare(pointB.selection, pointB.catalog.pin, { kind: 'guidance',
    evidence: [{ purpose: 'support', reference: pointB.site.evidence }], proposed: { question: 'Where is the branch selected?',
      scope: routeProposal([]).input.rule.scope, materials: ['fixed wrapper and its settings'],
      counterexamples: ['same return with a different action'] } });
  const shadow = await authorA.trial(proposalA.revision);
  assert.equal(shadow.baseline.status, 'unsupported');
  assert.equal(group(shadow.candidate).value, 'pay');
  assert.deepEqual(await installation.select(), { status: 'raw', reason: 'inactive' });
  const [reviewA, reviewB] = [bind(authorA), bind(authorB)];
  const submittedA = await reviewA.submit(proposalA.revision);
  const submittedB = await reviewB.submit(proposalB.revision);
  assert.notEqual(submittedA.id, submittedB.id);
  assert.deepEqual(await reviewA.submit(proposalA.revision), submittedA);
  const planA = (await reviewA.plan(submittedA.id)).trial;
  const staleB = (await reviewB.plan(submittedB.id)).trial;
  assert.equal(planA.binding.base, staleB.binding.base);
  assert.equal((await reviewA.trial(submittedA.id, planA.id)).verdict, 'supported');
  const first = await reviewA.merge(submittedA.id, planA.id);
  await assert.rejects(reviewB.trial(submittedB.id, staleB.id), { result: 'stale_input' });
  const replannedB = (await reviewB.plan(submittedB.id)).trial;
  assert.equal(replannedB.binding.base, first.receipt.revision);
  assert.equal((await reviewB.trial(submittedB.id, replannedB.id)).verdict, 'supported');
  const combined = await reviewB.merge(submittedB.id, replannedB.id);
  const qualified = await reviewB.qualify(combined.receipt.revision);
  assert.equal(qualified.status, 'eligible');
  const { formal, merge } = qualified.record;
  assert.equal(merge.combination, api.conventionCombination(formal.composition));
  const artifact = { reference: 'reviewed-artifact', formal: formal.revision, composition: formal.composition };
  host.db.put('staged:' + artifact.reference, artifact);
  host.approve('shadow-switch', { kind: 'activate', artifact: artifact.reference });
  assert.deepEqual(await installation.apply('shadow-switch'), { status: 'needs_trial' });
  assert.equal((await installation.trial('shadow-switch')).receipt.verdict, 'supported');
  const switched = await installation.apply('shadow-switch');
  assert.equal(switched.status, 'confirmed');
  installed = switched.receipt.after.active;
  assert.equal((await installation.select()).pin, installed);
  const { identifier } = await load(a, 'knowledge/identity');
  const managed = assembleManagedWorkspace(a, { ...routingPorts, sourceCoverage: independentCoverage(identifier) }, installation, bindings[0]);
  const current = await build(managed.run);
  const call = async (task, channel) => {
    const { selection, catalog } = await atProbe(managed.conventions, task, channel);
    return managed.investigate(selection, catalog.pin.input);
  };
  const used = await call(current, 'gray');
  assert.equal(used.baseline.installation, installed);
  assert.equal(group(used.baseline).value, 'pay');
  const ordinary = await call(current, 'ordinary');
  assert.equal(group(ordinary.baseline).value, 'pay');
  assert.equal((await call(beforeA, 'gray')).baseline.status, 'unsupported');
  const formalBinding = await adoptBinding({ w: a, k, git: (...args) => atGit(k, ...args), task: current, used,
    managed, ports: routingPorts, load, sourceCoverage: coverage.sourceCoverage });
  const exchange = join(base, 'exchange');
  const published = await publishBinding({ app, w: a, git: (...args) => atGit(k, ...args), formal: formalBinding, base, load, exchange });

  const sourceUnchanged = readFileSync(join(code, 'portal.mjs'), 'utf8');
  copyFileSync(new URL('partner/settings.json', raw), join(configuration, 'settings.json'));
  const on = commitSource(configuration, 'Gray switch on');
  const after = await build(managed.run);
  const redirected = await call(after, 'gray');
  assert.equal(redirected.baseline.installation, installed);
  assert.equal(group(redirected.baseline).value, 'partner');
  const stillOrdinary = await call(after, 'ordinary');
  assert.equal(group(stillOrdinary.baseline).value, 'pay');
  assert.equal(readFileSync(join(code, 'portal.mjs'), 'utf8'), sourceUnchanged);
  assert.equal(atGit(code, 'rev-parse', 'HEAD'), codeRevision);
  const withoutConfig = await build(managed.run, ['code']);
  const uncertain = await call(withoutConfig, 'gray');
  assert.equal(group(uncertain.baseline).state, 'needs_more');
  assert.ok(uncertain.questions.length);
  assert.equal(group((await call(withoutConfig, 'ordinary')).baseline).value, 'pay');
  assert.equal(coverage.observedConventionUses(uncertain.baseline).find(row => row.identity.output === routeIdentity.output).outcome, 'limited');

  const dependency = { kind: 'configuration', key: 'settings.json', revision: off };
  const oldReport = coverage.sourceCoverage(a, current.task, { sourceCoverageV: 1, authorize: () => true }, routingPorts);
  const newReport = coverage.sourceCoverage(a, after.task, { sourceCoverageV: 1, authorize: () => true }, routingPorts);
  function observedUse(result, locator, report, configurationRevision) {
    const row = coverage.observedConventionUses(result.baseline).find(part => part.identity.output === routeIdentity.output);
    const positions = row.evidence.origins.flatMap(origin => origin.positions);
    assert.ok(positions.some(at => at.source === 'configuration' && at.path === 'settings.json' && at.snapshot === configurationRevision));
    assert.ok(positions.some(at => at.source === 'code' && at.snapshot === codeRevision));
    const basis = [...new Map(positions.map(at => {
      const item = { kind: at.source === 'configuration' ? 'configuration' : 'source', key: at.path, revision: at.snapshot };
      return [JSON.stringify(item), item];
    })).values()];
    return { reference: result.revision, method: { installation: row.installation, revision: row.revision },
      partitions: report.pin.partitions, locator, outcome: row.outcome, fingerprint: group(result.baseline).value,
      complete: row.result === 'value' && row.outcome === 'selected' && !row.evidence.unresolved, basis: [basis] };
  }
  const usages = [observedUse(used, 'gray', oldReport, off), observedUse(ordinary, 'ordinary', oldReport, off)];
  const currentUses = new Map([['gray', redirected], ['ordinary', stillOrdinary]].map(([locator, result]) =>
    [locator, observedUse(result, locator, newReport, on)]));
  const impact = await coverage.reviewCoverageImpact({ uses: () => usages, replay(use) {
    const match = currentUses.get(use.locator);
    assert.equal(match.method.installation, use.method.installation);
    assert.equal(match.method.revision, use.method.revision);
    const { partitions, complete, outcome, fingerprint } = match;
    return { state: 'visible', partitions, complete, outcome, fingerprint };
  } }, { cause: 'changed', changed: [dependency] });
  assert.deepEqual(impact.map(({ action, reason }) => [action, reason]),
    [['recheck', 'outcome_or_basis_changed'], ['preserve', 'replayed_equivalent']]);

  for (const path of [a, b, code, configuration, k, published.precise]) {
    assert.equal(dirname(realpathSync(path)), base);
    renameSync(path, path + '-detached');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^path$/i.test(key) && key !== 'KB_GIT_EXE'));
  env.PATH = system32;
  const worker = fileURLToPath(new URL('./fixtures/v31/evaluation/read-binding.mjs', import.meta.url));
  const { ids, ruleId, approved, proof } = formalBinding;
  const subprocess = spawnSync(process.execPath, ['--no-experimental-sqlite', worker, reader, exchange, join(base, 'suite')], {
    cwd: base, env, encoding: 'utf8', input: JSON.stringify({ ids, ruleId, approved, proof,
      designer: published.designer, recipient: published.recipient }),
  });
  assert.ifError(subprocess.error);
  assert.equal(subprocess.status, 0, subprocess.stderr + subprocess.stdout);
  const receipt = JSON.parse(subprocess.stdout);
  assert.equal(receipt.sameView.received.usable, true);
  assert.equal(receipt.sameView.received.snapshot, published.designer);
  assert.deepEqual(receipt.scope, { design: { shown: 1, acceptedChoices: 1 }, recipient: { shown: 1, acceptedChoices: 1 } });
  assert.equal(receipt.crossAudience.originalArtifactStatus, 'version_mismatch');
  assert.equal(receipt.crossAudience.reassessed.snapshot, published.recipient);
  assert.equal(receipt.crossAudience.reassessed.usable, true);
  assert.equal(receipt.crossAudience.restricted.usable, false);
  assert.deepEqual([receipt.crossAudience.proofAfterCut.restricted, receipt.crossAudience.proofAfterCut.visible], [true, 0]);
  assert.equal(receipt.crossAudience.designDuringCut.usable, true);
  t.diagnostic(JSON.stringify({ software: writerBuild.version, source: writerBuild.source.fingerprint,
    W: [beforeA.workspace, beforeB.workspace], R: installed, K: formalBinding.approved,
    review: formalBinding.review, reviewGaps: formalBinding.reviewGaps.length, M: [published.designer, published.recipient],
    sourceFirstDifferences: formalBinding.firstDifferences, observedCandidate: formalBinding.observedCandidate,
    loadFault: published.loadFault, exactFault: published.exactFault, scopedImpact: impact, receipt }));
});
