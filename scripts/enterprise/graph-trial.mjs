import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const formalRef = 'refs/heads/main';
const principal = { tenant: 'synthetic-operators', reader: 'trial-reader' };
const records = {
  control: 'archive.inspection',
  first: 'archive.walkup',
  second: 'archive.evening',
  retired: 'archive.temporary',
  rule: 'archive.check',
  proof: 'archive.register',
};

const installed = (root, path) => import(pathToFileURL(join(root, 'kit', path + '.mjs')).href);

function configurationOf(input) {
  if (typeof input === 'string') {
    if (!isAbsolute(input)) throw new Error('Expected an absolute graph trial configuration path');
    try { input = JSON.parse(readFileSync(input, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
  }
  if (input && typeof input === 'object' && 'graph' in input) input = input.graph;
  if (!input || typeof input === 'object' && !Object.keys(input).length) return;
  const { connection, expiresAt } = input;
  if (input.format !== 1 || !connection || !['loopback-trial', 'isolated-trial'].includes(connection.mode) ||
      'authorization' in connection || 'credentialEnv' in connection ||
      expiresAt !== undefined && !(typeof expiresAt === 'string' && Date.parse(expiresAt) > Date.now())) {
    throw new Error('An approved disposable graph trial configuration is required');
  }
  const trial = connection.trial;
  const target = input.target ?? trial?.target;
  const audience = input.audience ?? trial?.audience;
  const approval = input.approval ?? trial?.approval;
  const scoped = [target, audience, approval].some(value => value !== undefined);
  if (scoped && ![target, audience, approval].every(value => typeof value === 'string' && !!value.trim()) ||
      connection.mode === 'isolated-trial' &&
        (!trial || trial.target !== target || trial.audience !== audience || trial.approval !== approval)) {
    throw new Error('The trial must pin one approved graph target and audience');
  }
  const { baseUrl, mode, timeoutMs, maxResponseBytes } = connection;
  return { format: 1, target, audience, approval, expiresAt,
    connection: { baseUrl, mode, timeoutMs, maxResponseBytes, ...(trial ? { trial: { target, audience, approval } } : {}) },
    exclusive: input.exclusive === true };
}

async function graphHealth(access, configured) {
  if (!configured) return { mode: 'graph', status: 'unavailable', reason: 'trial_configuration_missing' };
  const { createGraphReader } = await installed(realpathSync(access), 'api/enterprise-access');
  const reader = createGraphReader({ connection: configured.connection, authorize: () => false });
  try {
    return { mode: 'graph', status: 'ok', scope: configured.target ? 'isolated-trial' : 'health-only',
      health: reader.health(), semantic: 'unavailable', production: 'unavailable' };
  } finally { reader.close(); }
}

export async function doctorGraph({ access, configuration }) {
  return graphHealth(access, configurationOf(configuration));
}

function gitCommands(root, hooks) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' });
  return (...args) => execFileSync('git', [
    '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + hooks,
    '-c', 'user.name=Graph Trial Review', '-c', 'user.email=trial@example.invalid', ...args,
  ], { cwd: root, env, encoding: 'utf8', timeout: 30000 }).trim();
}

function localRecord(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function saveRecord(path, value) {
  const temp = join(dirname(path), '.trial-' + randomUUID());
  writeFileSync(temp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
  try { renameSync(temp, path); }
  finally { if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp); }
}

function bindingOf(workspace, access, config) {
  const hash = createHash('sha256').update(JSON.stringify(config));
  for (const [root, launcher, extra] of [[workspace, 'kb.cmd', '.agents/kb'], [access, 'kb-access.cmd', undefined]]) {
    const files = [join(root, launcher), ...extra ? [] : [join(root, 'release.json')]];
    for (const subdir of ['kit', ...extra ? [extra] : []]) {
      for (const entry of readdirSync(join(root, subdir), { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        if (!entry.isFile()) throw new Error('Expected regular files in the verified role package');
        files.push(join(entry.parentPath, entry.name));
      }
    }
    for (const path of files.sort()) {
      const content = readFileSync(path);
      hash.update(JSON.stringify([launcher, relative(root, path), content.length])).update(content);
    }
  }
  return hash.digest('hex');
}

/** The maintenance script only consumes the unpacked workspace/access roles and its isolated run directory. */
export async function openGraphTrial({ workspace, access, runDir, configuration }, fixed) {
  const config = configurationOf(configuration);
  if (!config?.target) throw new Error('The graph target is required to prepare a trial');
  const root = fixed?.root ?? mkdtempSync(join(realpathSync(runDir), 'graph-'));
  if (fixed && !fixed.existing) mkdirSync(root);
  if (realpathSync(root) !== root) throw new Error('The graph trial directory must stay in its run directory');
  const paths = Object.fromEntries(['W', 'K', 'source', 'hooks', 'delivery', 'reader'].map(name => {
    const dir = join(root, name);
    if (!fixed?.existing) mkdirSync(dir);
    else if (realpathSync(dir) !== dir) throw new Error('The original trial directories have changed');
    return [name, dir];
  }));
  if (!fixed?.existing) cpSync(join(workspace, '.agents', 'kb'), join(paths.W, '.agents', 'kb'), { recursive: true });
  const [{ assemble }, { assembleGraphPublication, bindEnterpriseWorkspace }, { renderRecord }] = await Promise.all([
    installed(workspace, 'api/workspace'), installed(workspace, 'api/enterprise-workspace'), installed(workspace, 'knowledge/format'),
  ]);
  const ports = { version: 'kb-enterprise-graph-trial/1' };
  const work = assemble(paths.W, ports);
  const git = gitCommands(paths.K, paths.hooks);
  const source = join(paths.source, 'register.md');
  if (!fixed?.existing) {
    git('init', '-q', '-b', 'main', '--template=' + paths.hooks);
    mkdirSync(join(paths.K, 'kb'));
    const put = record => writeFileSync(join(paths.K, 'kb', record.id + '.md'), renderRecord({
      evidence: [], ...record, ...['Capability', 'Scenario'].includes(record.type) ?
        { identity: { namespace: 'archive-trial', period: 'synthetic', key: record.id } } : {},
    }));
    const proof = [records.proof];
    const use = () => ({ id: 'requires-inspection', rel: 'uses', to: records.control, kind: 'implementation',
      text: 'Use the inspection decision', evidence: proof });
    put({ id: records.control, type: 'Capability', name: 'Archive inspection' });
    put({ id: records.first, type: 'Scenario', name: 'Walkup archive' });
    put({ id: records.second, type: 'Scenario', name: 'Evening archive', links: [use()] });
    put({ id: records.retired, type: 'Scenario', name: 'Temporary archive', links: [use()] });
    put({ id: records.proof, type: 'Evidence', name: 'Archive register', location: 'register.md:2', version: '1' });
    put({ id: records.rule, type: 'BusinessRule', name: 'Inspect before closing', controls: records.control,
      event: 'close', stage: 'inspection', claims: [{ id: 'decision', rev: 1, kind: 'implementation', text: 'A checked file is closed.',
        scope: 'archive', evidence: proof, effect: { returns: 'closed' } }] });
    git('add', '--', 'kb');
    git('commit', '-qm', 'Initial synthetic archive knowledge');
    writeFileSync(source, '# Archive rules\nWalkup archive uses Archive inspection.\n');
    const initialized = work(['init', '--config-file', '-', '--apply'], JSON.stringify({
      format: 1, sources: [{ id: 'desk', kind: 'directory', root: paths.source }],
      knowledge: { id: 'archive-k', root: paths.K, ref: formalRef },
    }));
    assert.equal(initialized.result, 'applied');
  }
  let granted = true;
  const reviewFile = join(root, 'synthetic-reviews.json');
  const review = { lookup: handoff => localRecord(reviewFile)?.[handoff.key], submit() { throw new Error('Only isolated manual review is used'); } };
  const trial = {
    receivingRoot: paths.delivery, connection: config.connection, expiresAt: config.expiresAt,
    scope: { target: config.target, audience: config.audience, approval: config.approval,
      namespace: 'archive-trial', semanticVersion: 'kb.reading/1', policy: 'archive-trial-ops' },
    review,
    authorize: request => granted && request.target === config.target && request.audience === config.audience,
    authorizeRead: (request, reader) => granted && request.target === config.target && request.audience === config.audience &&
      (!reader || reader.tenant === principal.tenant && reader.reader === principal.reader),
    // An explicit operator assertion in this disposable trial only. No production gateway can use this adapter.
    exclusiveLine: () => config.exclusive,
  };
  function create(options = {}) { return assembleGraphPublication({ ...trial, root: paths.W, ports, ...options }); }
  function command(action, request) {
    return bindEnterpriseWorkspace(paths.W, ['graph-publish', action, '--request-file', '-'], { ...ports, graphPublication: trial })
      .run(JSON.stringify(request));
  }
  let turn = 0;
  function prepare() {
    turn++;
    if (turn > 1) writeFileSync(source, '# Archive rules\nStreet archive uses Archive inspection.\n');
    const task = work(['build', '--source', 'desk', '--goal-file', '-'], 'Verify archive handover');
    const { writeRevision: at } = work(['review', task.task, '--summary']);
    const refs = work(['review', task.task, '--section', '/writeReferences', '--page-size', '100']).review.records.map(row => row.value);
    const ref = name => refs.find(row => row.kind === 'object' && row.name === name)?.ref;
    const from = ref('Walkup archive'), to = ref('Archive inspection');
    assert.ok(from && to, JSON.stringify(refs));
    const original = 'source(desk)/register.md#L2-L2';
    const intent = turn === 1 ? {
      id: 'link', op: 'link', target: from, to,
      relation: 'uses', kind: 'implementation', text: 'Use the current inspection decision', basis: [original],
    } : { id: 'rename', op: 'rename', target: from, name: 'Street archive', basis: [original] };
    const saved = work(['write', task.task, '--request-file', '-'], { request: 'archive-' + turn, at, mode: 'apply', intents: [intent] });
    assert.equal(saved.result, 'saved', JSON.stringify(saved.items));
    const candidate = work(['prepare', task.task]);
    assert.equal(candidate.result, 'prepared', JSON.stringify(candidate));
    const handoff = workGit(task.task, candidate.key, 'handoff').handoff;
    return { task: task.task, preparation: candidate.key, handoff, patch: candidate.patch };
  }
  const { assembleGitReview } = await installed(workspace, 'enterprise/workspace/git-review');
  const workGit = (task, preparation, action, revision) =>
    assembleGitReview(paths.W, { ports, review })(task, { format: 'kb.git-review/1', action, preparation, revision });
  function merge(prepared, removed = []) {
    git('apply', '--index', join(paths.W, prepared.patch));
    if (removed.length) git('rm', '--', ...removed.map(id => 'kb/' + id + '.md'));
    git('commit', '-qm', 'Manual trial adoption ' + turn);
    approve(prepared, 'approved');
    return git('rev-parse', formalRef);
  }
  function approve(prepared, state) {
    const key = prepared.handoff.key;
    saveRecord(reviewFile, { ...localRecord(reviewFile), [key]: { key, id: 'synthetic-review-' + turn, state } });
  }
  function install(binding) {
    const end = Math.min(Date.now() + 900_000, config.expiresAt ? Date.parse(config.expiresAt) : Infinity);
    const path = join(paths.reader, 'kb.graph-reading.json');
    const installation = { format: 1, expiresAt: new Date(end).toISOString(),
      cursorKey: localRecord(path)?.cursorKey ?? randomBytes(32).toString('hex'), connection: config.connection, bindings: binding ? [binding] : [] };
    saveRecord(path, installation);
  }
  function read(request) {
    const windows = process.platform === 'win32';
    const file = windows ? process.env.ComSpec : process.execPath;
    const args = windows ? ['/d', '/s', '/c', '""' + join(access, 'kb-access.cmd') + '""'] :
      [join(access, 'kit/enterprise/access/entry.mjs')];
    const reply = spawnSync(file, args, {
      cwd: paths.reader, encoding: 'utf8', input: JSON.stringify({ providerV: 2, requestId: randomBytes(8).toString('hex'),
        target: config.target, ...request }) + '\n',
      env: { ...process.env, KB_NODE_EXE: process.execPath, KB_ENTERPRISE_READING_ROOT: paths.reader },
      windowsVerbatimArguments: windows, timeout: 30_000,
    });
    if (reply.error) throw reply.error;
    return JSON.parse(reply.stdout.trim().split('\n').at(-1));
  }
  return { root, paths, config, records, principal, create, command, prepare, merge, approve, install, read,
    reconcileAdoption: ({ task, preparation, revision }) => workGit(task, preparation, 'reconcile', revision),
    authorize: value => { granted = value; } };
}

export async function trialGraph({ workspace, access, runDir, configuration, allowTrialWrite }) {
  const configured = configurationOf(configuration);
  if (!configured?.target) {
    const health = await graphHealth(access, configured);
    return health.status === 'ok' ? { ...health, state: 'health_only' } : health;
  }

  const root = join(realpathSync(runDir), 'graph-trial');
  const stateFile = join(root, 'trial-run.json');
  const existing = lstatSync(root, { throwIfNoEntry: false });
  const bound = bindingOf(workspace, access, configured);
  let run = existing && localRecord(stateFile);
  if (existing && (!existing.isDirectory() || realpathSync(root) !== root || run?.format !== 1 || run.bound !== bound)) {
    throw new Error('The original trial run does not match these role packages or this approval');
  }
  const health = await graphHealth(access, configured);
  if (health.status !== 'ok') return health;
  if (allowTrialWrite === true && (!configured.exclusive || !configured.expiresAt)) {
    return { ...health, state: 'limited',
      reason: configured.exclusive ? 'trial_approval_expiry_missing' : 'exclusive_trial_not_confirmed' };
  }

  const trial = await openGraphTrial({ workspace, access, runDir, configuration: configured }, { root, existing: !!existing });
  if (!run) {
    const prepared = trial.prepare();
    const revision = trial.merge(prepared);
    run = { format: 1, bound, task: prepared.task, preparation: prepared.preparation, revision };
    saveRecord(stateFile, run);
  }
  const { task, preparation, revision } = run;
  const request = { task, preparation, revision };
  const adoption = trial.reconcileAdoption(request);
  if (adoption.publishable?.revision !== revision || adoption.review?.state !== 'approved') {
    throw new Error('The original synthetic Git adoption is no longer authorized');
  }
  if (allowTrialWrite !== true) {
    const preview = trial.command('preview', request);
    assert.equal(preview.result, 'preview');
    const groups = preview.plan.groups.length;
    return { ...health, state: 'preview', revision, groups, plannedLoads: 2 * groups,
      retention: 'at most three versions on the same knowledge line; protected versions are checked before loading' };
  }

  const graph = trial.create();
  try {
    if (!run.manifest) {
      const sent = graph.publish(task, preparation, { revision });
      assert.equal(sent.result, 'recorded');
      assert.ok(sent.manifest && sent.groups.length);
      const { plan } = graph.progress(sent.manifest);
      run = { ...run, manifest: sent.manifest, plan };
      saveRecord(stateFile, run);
    }
    const manifest = run.manifest;
    const progress = graph.progress(manifest);
    if (progress.revision !== revision || progress.plan !== run.plan || !progress.groups.length ||
        progress.current && !progress.groups.some(group => group.promoted === progress.current)) {
      throw new Error('The original graph publication intent has changed');
    }
    const limited = reason => ({ ...health, state: 'limited', reason, revision, candidate: manifest });
    for (const { group, promoted } of progress.groups) {
      if (promoted) continue;
      const checked = graph.verify({ manifest });
      if (checked.result !== 'verified') return limited('candidate_unverified');
      try { graph.activate(manifest, group); }
      catch (error) {
        if (error.result !== 'stale_input' && error.result !== 'unavailable') throw error;
        return limited('activation_unverified');
      }
    }
    if (graph.verify({ manifest }).result !== 'verified') return limited('published_view_unverified');
    const binding = graph.bind(principal);
    if (!binding || graph.progress(manifest).current !== binding.current) return limited('published_view_unreadable');
    trial.install(binding);
    const answer = trial.read({ op: 'neighbors', snapshot: binding.current, roots: [records.control], relation: 'uses', direction: 'in' });
    if (answer.status !== 'ok' || answer.items.length !== 3) return limited('published_read_unverified');
    return { ...health, state: 'verified', revision, candidate: manifest, snapshot: binding.current,
      observed: { relations: answer.items.length, status: answer.status } };
  } finally { graph.close(); }
}
