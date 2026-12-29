import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openSuiteReader } from './suite-reader.mjs';

const target = 'parcel-desk';
const audience = 'desk-staff';
const formalRef = 'refs/heads/main';
const before = 'parcel.sealed 或 parcel.weighed 时返回 ACCEPT，否则返回 HOLD。';
const after = 'parcel.sealed 且 parcel.weighed 时返回 ACCEPT，否则返回 HOLD。';
const label = '交接凭单';
const ordinary = '包裹交接单是记录寄送与接收的签收凭证。';
const exception = '外包装破损的包裹必须先由值班人查验，再办理交接。';
const unconfirmed = '标记不清';
const unchanged = 'parcel.fragile 时返回 RED，否则返回 PLAIN。';
const checksum = text => createHash('sha256').update(text).digest('hex');

function sourceCode(operator) {
  return [
    'export function intake(parcel) {',
    '  if (parcel.sealed ' + operator + ' parcel.weighed) return "ACCEPT";',
    '  return "HOLD";',
    '}',
    '',
    'export function mark(parcel) {',
    '  if (parcel.fragile) return "RED";',
    '  return "PLAIN";',
    '}',
    '',
  ].join('\n');
}

function installed(root, command, args, input, settings = {}) {
  const options = { encoding: 'utf8', input: typeof input === 'string' ? input : JSON.stringify(input), ...settings,
    timeout: 60000, maxBuffer: 16 * 1024 * 1024 };
  const exe = join(root, command);
  const invocation = [exe, ...args].map(value => '"' + value + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + invocation + '"'], {
    ...options, windowsVerbatimArguments: true, env: { ...options.env, KB_NODE_EXE: process.execPath },
  });
  assert.ifError(result.error);
  if (!result.stdout) throw new Error(command + ' exited ' + result.status + ': ' + result.stderr);
  return { code: result.status, body: JSON.parse(result.stdout) };
}

function ok(receipt, result, command) {
  assert.equal(receipt.code, 0, command + ': ' + JSON.stringify(receipt.body));
  if (result) assert.equal(receipt.body.result, result, command + ': ' + JSON.stringify(receipt.body));
  return receipt.body;
}

function gitIn(root, env, hooks) {
  return (...args) => execFileSync('git.exe', [
    '-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Local Trial Reviewer', '-c', 'user.email=review@example.invalid', ...args,
  ], { cwd: root, env, encoding: 'utf8', timeout: 30000 }).trim();
}

function workCommands(workspace, cwd, env) {
  const call = (args, input) => installed(workspace, 'kb.cmd', args, input, { cwd, env });
  const work = (args, input, expected) => ok(call(args, input), expected, args[0]);
  return { call, work };
}

function writeProse(work, task, header, text) {
  const { writeRevision: at } = work(['review', task, '--summary']);
  return work(['write', task, '--request-file', '-'], [
    'format: kb.prose/1', 'at: ' + at, ...Object.entries(header).map(([key, value]) => key + ': ' + value),
    '', text,
  ].join('\n'), 'saved');
}

function recordDeskRules(work, task, item) {
  const evidence = new Map([5, 6, 7, 8].map(line => [line, work(['read', task, '--item', item,
    '--source', 'desk', '--path', 'desk.md', '--lines', line + '-' + line], undefined, 'ok').evidence]));
  const { writeRevision: at } = work(['review', task, '--summary']);
  const basis = line => [evidence.get(line)];
  const group = 'desk-conditions';
  const event = '办理交接', scope = '依据外包装办理交接';
  const target = '@gate';
  const action = { group, target, event, scope };
  const categories = [{ id: 'gate', type: 'Capability', name: event }, { id: 'counter', type: 'Scenario', name: '窗口交接' },
    { id: 'hold', type: 'Scenario', name: '临时收存' }];
  const branches = [{ id: 'ordinary', condition: '完好', result: '常规签收', at: 7 },
    { id: 'damage', condition: '破损', result: '先查验', at: 8 }];
  const intents = [
    ...categories.map(row => ({ ...row, op: 'object', group, anchor: row.name, basis: basis(5) })),
    ...categories.slice(1).map(row => ({ id: 'use-' + row.id, op: 'link', group,
      target: '@' + row.id, to: target, relation: 'uses', basis: basis(5) })),
    { id: 'check', op: 'inventory', entry: 'action', ...action, axis: ['外包装 = 完好, 破损'], unknown: ['外包装 = ' + unconfirmed], basis: basis(6) },
    { id: 'stateless', op: 'inventory', entry: 'state', ...action, state: 'stateless',
      reason: '交接结果只随外包装决定', basis: basis(6) },
    ...branches.flatMap(row => {
      const basisAt = basis(row.at);
      const condition = { when: ['外包装 = ' + row.condition], effect: ['返回 = ' + row.result], basis: basisAt };
      return [
        { id: row.id + '-exit', op: 'inventory', entry: 'exit', ...action, ...condition },
        { id: row.id, op: 'rule', ...action, ...condition, use: '@counter', name: row.result,
          kind: 'implementation', text: '外包装' + row.condition + '时返回' + row.result + '。', exit: '@' + row.id + '-exit',
          stage: '受理', stageBasis: basisAt, state: 'stateless' },
      ];
    }),
  ];
  return work(['write', task, '--request-file', '-'], { request: 'desk-existing-rules', at, mode: 'apply', intents }, 'saved');
}

function storedGitReview(workspace, at, task, preparation, expectedHead) {
  return import(pathToFileURL(join(workspace, 'kit/enterprise/workspace/git-review.mjs'))).then(({ assembleGitReview }) => {
    let submissions = 0;
    const receiptFile = join(at, 'review-system.json');
    const lookup = () => existsSync(receiptFile) ? JSON.parse(readFileSync(receiptFile, 'utf8')) : undefined;
    const run = assembleGitReview(workspace, { review: { lookup, submit(change, bytes) {
      submissions++;
      assert.equal(checksum(bytes), change.patchSha256);
      writeFileSync(receiptFile, JSON.stringify({ key: change.key, id: 'desk-review', state: 'pending' }), { flag: 'wx' });
      throw new Error('Simulated lost transmission after the reviewer saved the request.');
    } } });
    const request = { format: 'kb.git-review/1', action: 'submit', preparation };
    assert.throws(() => run(task, request), /Simulated lost transmission/);
    const retried = run(task, request);
    assert.equal(retried.review.state, 'pending');
    assert.equal(submissions, 1);
    writeFileSync(receiptFile, JSON.stringify({ ...retried.review, state: 'rejected' }));
    const rejected = run(task, { ...request, action: 'reconcile', revision: expectedHead });
    assert.equal(rejected.result, 'rejected');
    assert.equal(rejected.publishable, undefined);
    return { review: rejected.review.id, state: rejected.result, submissions };
  });
}

function statusFor(response) {
  return { status: response.status, version: response.snapshot, count: response.items?.length };
}

/** Uses only two unpacked candidates and a fresh run directory supplied by the maintenance launcher. */
export async function trialLocal({ workspace, access, runDir }) {
  if (![workspace, access, runDir].every(value => typeof value === 'string' && isAbsolute(value))) {
    throw new Error('Use absolute roots for the two kits and the trial.');
  }
  if (['kb.workspace.json', '.kb'].some(name => existsSync(join(workspace, name)))) {
    return { mode: 'local', status: 'unavailable', reason: 'The local trial requires a fresh unpacked workspace copy.' };
  }
  const root = join(realpathSync(runDir), 'local-journey');
  mkdirSync(root);
  const code = join(root, 'code'), policy = join(root, 'policy'), k = join(root, 'K'), hooks = join(root, 'hooks');
  const published = join(root, 'sealed'), suite = join(root, 'suite');
  for (const dir of [code, policy, k, hooks, published, suite]) mkdirSync(dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:GIT_|KB_ENTERPRISE_|KB_USE_CHECK_SUGGESTIONS)/i.test(key)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0' });
  const { call, work } = workCommands(workspace, root, env);
  const help = call(['git-review', '--help']);
  if (help.code !== 0 || !help.body.usage?.startsWith('kb.cmd git-review ')) {
    return { mode: 'local', status: 'unavailable', reason: 'The installed workspace lacks Enterprise Git review commands.' };
  }
  const sourceGit = gitIn(code, env, hooks), git = gitIn(k, env, hooks);
  sourceGit('init', '-q', '-b', 'main', '--template=' + hooks);
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  const changeSource = operator => {
    writeFileSync(join(code, 'intake.mjs'), sourceCode(operator));
    sourceGit('add', '--', 'intake.mjs');
    sourceGit('commit', '-qm', operator === '||' ? 'Original intake rule' : 'Require both checks');
  };
  changeSource('||');
  writeFileSync(join(policy, 'desk.md'), [
    '# 包裹交接', ordinary, '仓务部门把包裹交接单称作交接凭单。', exception,
    '办理交接包含窗口交接与临时收存。', '交接结果只随外包装决定。外包装完好、破损时有规定，标记不清时仍待核。',
    '受理时，外包装完好则返回常规签收。', '受理时，外包装破损则返回先查验。',
    '签收凭证是记录交接的书面材料。', '包裹交接单属于签收凭证。',
    '接收记录是收件人保留的交接凭证。', '寄送存根是寄件人保留的交接凭证。',
    '包裹交接单分成接收记录和寄送存根。核对接收看接收记录，核对寄送看寄送存根。', '',
  ].join('\n'));
  const cfg = { format: 1, knowledge: { id: target, root: k, ref: formalRef },
    sources: [{ id: 'operation', kind: 'git', root: code }, { id: 'desk', kind: 'directory', root: policy }],
    authoring: { identity: { strategy: 'anchored-local/1', namespace: 'parcel-lab', period: 'trial' } },
    domain: { review: 'desk-review', spaces: ['仓务'] } };
  work(['init', '--config-file', '-'], cfg, 'preview');
  work(['init', '--config-file', '-', '--apply'], cfg, 'applied');
  const begin = previous => work(['build', '--source', 'operation', '--source', 'desk',
    ...(previous ? ['--previous', previous] : []), '--goal-file', '-'], '核对包裹收件的返回条件及交接凭单');
  const first = begin();
  assert.equal(work(['read', first.task, '--item', first.next.item, '--source', 'operation', '--path', 'intake.mjs', '--lines', '1-4']).result, 'ok');
  const codeWrite = writeProse(work, first.task, { name: 'intake', type: 'Capability', kind: 'implementation' },
    '## 收件\n' + before + '\n依据 source(operation)/intake.mjs#L1-L4\n\n## 标色\n' + unchanged + '\n依据 source(operation)/intake.mjs#L6-L9\n');
  const policyPage = writeProse(work, first.task, { name: '包裹交接单', type: 'BusinessObject', kind: 'document' },
    '## 凭证\n' + ordinary + '\n依据 source(desk)/desk.md#L2\n\n## 部门称呼\n仓务部门把包裹交接单称作交接凭单。\n依据 source(desk)/desk.md#L3\n\n## 破损例外\n' + exception + '\n依据 source(desk)/desk.md#L4\n\n## 类别\n包裹交接单属于签收凭证。\n依据 source(desk)/desk.md#L10\n');
  const policyRef = policyPage.items[0].ref;
  const parent = writeProse(work, first.task, { name: '签收凭证', type: 'BusinessObject', kind: 'document' },
    '## 凭证\n签收凭证是记录交接的书面材料。\n依据 source(desk)/desk.md#L9\n').items[0].ref;
  const { writeRevision } = work(['review', first.task, '--summary']);
  const domain = work(['write', first.task, '--request-file', '-'], [
    'request: desk-alias', 'mode: apply', 'at: ' + writeRevision, '## alias domain',
    'kind: label', 'target: ' + policyRef, 'name: ' + label, 'domain-space: 仓务',
    'domain-from: open', 'domain-until: open', 'basis: source(desk)/desk.md#L3', 'text: 受理窗口使用这一称呼。', '',
    '## category domain', 'kind: is_a', 'target: ' + policyRef, 'to: ' + parent, 'domain-space: 仓务',
    'domain-axis: 交接:类型', 'domain-from: 2026-01-01T00:00:00+08:00', 'domain-until: open',
    'basis: source(desk)/desk.md#L10', 'text: 按凭证定义归类。', '',
  ].join('\n'), 'recorded');
  assert.deepEqual(domain.domain.map(row => row.status), ['recorded', 'recorded']);
  const category = domain.domain.find(row => row.id === 'category');
  const deskWrite = recordDeskRules(work, first.task, first.next.item);

  const gitReview = (task, preparation, action, revision) => call(['git-review', task, '--request-file', '-'],
    { format: 'kb.git-review/1', action, preparation, ...(revision && { revision }) });
  function reviewed(task, prepared, branch, requiredPage) {
    const { key } = prepared;
    const offered = ok(gitReview(task, key, 'handoff'), 'ready', 'handoff');
    assert.equal(offered.handoff.patch, prepared.patch);
    assert.equal(ok(gitReview(task, key, 'reconcile'), 'not_seen', 'before merge').publishable, undefined);
    // The isolated local reviewer controls the real Git ref. The workspace only exports the reviewed patch.
    git('switch', '-qc', branch);
    git('apply', '--index', join(workspace, offered.handoff.patch));
    const finalPage = requiredPage && readFileSync(join(k, requiredPage));
    if (requiredPage) git('restore', '--source=HEAD', '--staged', '--worktree', '--', requiredPage);
    git('commit', '-qm', 'Reviewed KB change ' + offered.handoff.key);
    if (offered.head) {
      git('switch', '-q', 'main');
      git('merge', '--ff-only', branch);
    } else git('branch', '-M', 'main');
    if (requiredPage) {
      const check = state => {
        const incomplete = gitReview(task, key, 'reconcile');
        assert.equal(incomplete.code, 4);
        assert.equal(incomplete.body.publishable, undefined);
        assert.equal(incomplete.body.adoption.reading.files.find(row => row.path === requiredPage).state, state);
      };
      check('not_seen');
      const file = join(k, requiredPage);
      writeFileSync(file, Buffer.concat([finalPage, Buffer.from('\n错稿，待更正。\n')]));
      git('add', '--', requiredPage);
      git('commit', '-qm', 'Synthetic changed reading file');
      check('modified');
      writeFileSync(file, finalPage);
      git('add', '--', requiredPage);
      git('commit', '-qm', 'Complete and verify the reviewed patch');
    }
    const revision = git('rev-parse', formalRef);
    const recovered = ok(gitReview(task, key, 'reconcile'), 'adopted', 'lost notification recovery');
    const replay = ok(gitReview(task, key, 'reconcile', revision), 'adopted', 'notification replay');
    const wrongRevision = gitReview(task, key, 'reconcile', '0'.repeat(revision.length));
    assert.equal(wrongRevision.code, 4);
    assert.equal(wrongRevision.body.publishable, undefined);
    assert.deepEqual(replay.publishable, recovered.publishable);
    assert.equal(recovered.publishable.revision, revision);
    assert.equal(git('rev-parse', formalRef), revision);
    return recovered;
  }
  async function checkTrustedApproval(task, preparation, manual) {
    const { assembleGitReview } = await import(pathToFileURL(join(workspace, 'kit/enterprise/workspace/git-review.mjs')));
    let receipt;
    const run = assembleGitReview(workspace, { review: {
      lookup: change => receipt && { key: change.key, id: 'accepted-desk-review', ...receipt },
      submit: () => assert.fail('reconciliation never submits a review'),
    } });
    const request = { format: 'kb.git-review/1', action: 'reconcile', preparation, revision: manual.publishable.revision };
    const states = [];
    for (const [state, expected] of [[undefined, 'awaiting_approval'], ['pending', 'awaiting_approval'], ['rejected', 'rejected']]) {
      receipt = state && { state };
      const result = run(task, request);
      assert.equal(result.result, expected);
      assert.equal(result.publishable, undefined);
      states.push({ review: state ?? 'missing', result: result.result });
    }
    receipt = { key: 'another-change', state: 'approved' };
    assert.throws(() => run(task, request), { result: 'unavailable' });
    receipt = { state: 'approved' };
    const approved = run(task, request);
    assert.equal(approved.result, 'adopted');
    assert.deepEqual(approved.publishable, manual.publishable);
    states.push({ review: approved.review.state, result: approved.result });
    return states;
  }

  const seal = (adopted, name, previous, recipient = audience, allowed, readTarget = target) => {
    const indexed = ok(installed(workspace, 'kit/cli/kb-index.cmd', [], {
      root: k, ref: adopted.ref, namespace: 'parcel-lab', target: readTarget, audience: recipient, output: join(published, name + '.sqlite'),
      ...(previous && { previous: previous.output }), ...(allowed && { allowed }),
    }, { cwd: root, env }), undefined, 'seal SQLite');
    assert.equal(indexed.revision, adopted.revision);
    return indexed;
  };
  const member = (result, name) => result.changes.added.find(row => row.after.name === name).id;
  const layout = { format: 'kb.layout/1', root: '阅读', template: 'basic/1', views: ['flow'],
    nodes: [{ id: 'flow', title: '业务', children: [] }],
    entries: [
      { id: 'intake', title: '收件条件', home: 'flow', members: [{ record: member(codeWrite, 'intake') }] },
      { id: 'hold', title: '临时收存', home: 'flow', members: [{ record: member(deskWrite, '临时收存') }] },
    ] };
  const plan = { format: 'kb.organize/1', target, base: null, layout };
  const args = ['prepare', first.task, '--request-file', '-'];
  const preview = work(args, { ...plan, action: 'preview' }, 'ok');
  const prepared = work(args, { ...plan, action: 'prepare', previewDigest: preview.reading.previewDigest }, 'prepared');
  const manualPath = prepared.reading.tree.items.find(row => row.entry === 'hold').path;
  const changedPath = prepared.reading.tree.items.find(row => row.entry === 'intake').path;
  changeSource('&&');
  // Earlier task keeps its exact original regardless of the new source HEAD.
  const pinned = work(['read', first.task, '--item', first.next.item, '--source', 'operation', '--path', 'intake.mjs', '--lines', '1-4']);
  assert.match(pinned.content, /\|\|/);
  const adopted = reviewed(first.task, prepared, 'desk-first-review').publishable;
  const old = seal(adopted, 'first');
  assert.ok(old.domain);

  function update(task, withDomain = false) {
    const references = work(['review', task, '--section', '/writeReferences', '--page-size', '100']).review.records.map(row => row.value);
    const previous = references.find(row => row.kind === 'claim' && JSON.stringify(row).includes(before.slice(0, -1)));
    assert.ok(previous, 'the original claim must be read from K');
    writeProse(work, task, { replace: previous.ref, reason: '程序要求同时完成两项检查' },
      '## 收件\n' + after + '\n依据 source(operation)/intake.mjs#L1-L4\n');
    if (withDomain) {
      const receive = writeProse(work, task, { name: '接收记录', type: 'BusinessObject', kind: 'document' },
        '## 收件凭证\n接收记录是收件人保留的交接凭证。\n依据 source(desk)/desk.md#L11\n\n' +
        '## 用途分开\n包裹交接单分成接收记录和寄送存根。核对接收看接收记录，核对寄送看寄送存根。\n依据 source(desk)/desk.md#L13\n').items[0].ref;
      const dispatch = writeProse(work, task, { name: '寄送存根', type: 'BusinessObject', kind: 'document' },
        '## 寄件凭证\n寄送存根是寄件人保留的交接凭证。\n依据 source(desk)/desk.md#L12\n').items[0].ref;
      const { writeRevision } = work(['review', task, '--summary']);
      const domainChange = work(['write', task, '--request-file', '-'], [
        'request: new-desk-types', 'mode: apply', 'at: ' + writeRevision, '## remove-category domain',
        'target: ' + category.proposal, 'domain-action: withdraw', 'domain-prior: ' + category.digest,
        'text: 用途拆开后先按实际凭证核对，不沿用原分类。', '',
        '## route-old domain', 'kind: evolution', 'domain-change: split', 'domain-source: 包裹交接单',
        'domain-to: ' + receive + ' when 目的 = 核对接收', 'domain-to: ' + dispatch + ' when 目的 = 核对寄送',
        'domain-space: 仓务', 'domain-from: 2026-07-01T00:00:00+08:00', 'domain-until: open',
        'basis: source(desk)/desk.md#L13', 'text: 普通旧称呼可能对应两份材料，按问题用途选择。', '',
      ].join('\n'), 'recorded');
      assert.deepEqual(domainChange.domain.map(row => row.status), ['recorded', 'recorded']);
    }
    return work(['prepare', task], undefined, 'prepared');
  }
  const stale = begin(first.task);
  const stalePatch = update(stale.task);
  const rejected = await storedGitReview(workspace, root, stale.task, stalePatch.key, adopted.revision);
  assert.equal(git('rev-parse', formalRef), adopted.revision);
  writeFileSync(join(k, 'README.md'), '# 值班人保留的工作说明\n');
  const preservedPage = readFileSync(join(k, manualPath), 'utf8') + '\n人工补记：临时收存仍走原值班流程。\n';
  writeFileSync(join(k, manualPath), preservedPage);
  git('add', '--', 'README.md', manualPath);
  git('commit', '-qm', 'Preserve a manual reading page');
  const displaced = gitReview(stale.task, stalePatch.key, 'handoff');
  assert.equal(displaced.code, 4);
  assert.equal(displaced.body.result, 'stale_input');
  assert.equal(displaced.body.publishable, undefined);
  const second = begin(first.task);
  const updatePatch = update(second.task, true);
  assert.ok(updatePatch.reading.conflicts.some(row => row.path === manualPath && row.why === 'edited'));
  assert.ok(updatePatch.reading.files.items.some(row => row.path === changedPath));
  assert.ok(!updatePatch.reading.files.items.some(row => row.path === manualPath));
  const merged = reviewed(second.task, updatePatch, 'desk-update-review', changedPath);
  assert.equal(merged.adoption.reading.result, 'differs');
  assert.ok(merged.adoption.reading.conflicts.some(row => row.path === manualPath && row.why === 'edited'));
  assert.ok(merged.gaps.length);
  const latest = merged.publishable;
  const approvals = await checkTrustedApproval(second.task, updatePatch.key, merged);
  assert.equal(readFileSync(join(k, manualPath), 'utf8'), preservedPage);
  assert.equal(readFileSync(join(k, 'README.md'), 'utf8'), '# 值班人保留的工作说明\n');
  assert.ok(git('ls-files', 'kb-layout/layout.json').includes('kb-layout/layout.json'));
  const current = seal(latest, 'updated', old);
  const other = seal(latest, 'restricted', undefined, 'visitor', [], 'visitor');
  assert.notEqual(old.snapshot, current.snapshot);
  assert.ok(current.domain);

  const entry = row => ({ snapshot: row.snapshot, path: row.output, knownAt: row.knownAt, ...(row.domain && { domain: row.domain }) });
  const bindingFile = join(published, 'kb.reading.json');
  const readerBinding = { format: 2, cursorKey: randomBytes(32).toString('hex'),
    targets: [{ id: target, audience, current: current.snapshot, snapshots: [entry(old), entry(current)],
      principal: { tenant: 'local-trial', reader: 'desk-reader' } },
    { id: 'visitor', audience: 'visitor', current: other.snapshot, snapshots: [entry(other)] }] };
  writeFileSync(bindingFile, JSON.stringify(readerBinding));
  const configured = workCommands(workspace, root, { ...env, KB_ENTERPRISE_READING_ROOT: published });
  const doctor = configured.work(['doctor']);
  assert.equal(doctor.enterprise.reading.status, 'configured');
  assert.equal(doctor.enterprise.reading.mode, 'sqlite');
  const opened = configured.work(['ask', '--request-file', '-'], {
    providerV: 2, requestId: 'workspace-open', target, op: 'open', purpose: '核对工作区安装的正式读取范围',
  });
  assert.equal(opened.status, 'ok');
  assert.equal(opened.snapshot, current.snapshot);
  const archived = [[workspace, join(root, 'offline-workspace')], [k, join(root, 'offline-K')],
    [code, join(root, 'offline-code')], [policy, join(root, 'offline-policy')]];
  for (const [live, isolated] of archived) renameSync(live, isolated);
  try {
    const readingEnv = { SystemRoot: env.SystemRoot, ComSpec: env.ComSpec,
      Path: join(env.SystemRoot, 'System32'), KB_ENTERPRISE_READING_ROOT: published, TEMP: root, TMP: root };
    const send = (op, request, code = 0) => {
      const reply = installed(access, 'kb-access.cmd', [], { requestId: op, target, ...request, op }, { cwd: suite, env: readingEnv });
      assert.equal(reply.code, code, JSON.stringify(reply.body));
      return reply.body;
    };
    const lookup = (snapshot, name = label) => send('lookup', { domainV: 1, snapshot, space: '仓务', name });
    const oldName = lookup(old.snapshot), currentName = lookup(current.snapshot);
    assert.deepEqual(oldName.items.map(row => row.id), currentName.items.map(row => row.id));
    assert.equal(currentName.items[0].matched[0].by, 'label');
    const parents = snapshot => send('parents', { domainV: 1, snapshot, subject: oldName.items[0].id,
      axis: '交接:类型', space: '仓务', asOf: '2026-08-01T00:00:00Z' });
    assert.equal(parents(old.snapshot).items[0].name, '签收凭证');
    assert.equal(parents(current.snapshot).items.length, 0);
    const successors = send('successors', { domainV: 1, snapshot: current.snapshot, space: '仓务',
      sourceRef: oldName.items[0].ref, asOf: '2026-08-01T00:00:00Z' });
    assert.equal(successors.items[0].destinations.length, 2);
    assert.ok(successors.items[0].destinations.every(choice => choice.state === 'unknown'));

    const codeAt = snapshot => send('resolve', { providerV: 2, snapshot, names: ['intake'] }).items[0];
    const oldObject = codeAt(old.snapshot), currentObject = codeAt(current.snapshot);
    assert.equal(oldObject.id, currentObject.id);
    // Find the actual formal clauses through the runtime package, not the original workspace receipts.
    const claims = snapshot => {
      const object = codeAt(snapshot);
      return send('fetch', { providerV: 2, snapshot, refs: [object.ref], projection: 'record' }).items[0];
    };
    const prior = claims(old.snapshot), next = claims(current.snapshot);
    assert.match(JSON.stringify(prior), /parcel.sealed 或 parcel.weighed/u);
    assert.match(JSON.stringify(next), /parcel.sealed 且 parcel.weighed/u);
    assert.ok(JSON.stringify(prior).includes(unchanged) && JSON.stringify(next).includes(unchanged));
    const wrongVersion = send('open', { providerV: 2, requestedSnapshot: 'unlisted-snapshot', purpose: '核对版本' }, 4);
    assert.equal(wrongVersion.status, 'version_mismatch');
    const deniedTarget = send('open', { providerV: 2, target: 'unregistered', purpose: '核对权限' }, 3);
    assert.equal(deniedTarget.status, 'denied');
    const deskView = snapshot => {
      const desk = send('resolve', { providerV: 2, snapshot, names: ['办理交接'] }).items[0];
      const rows = send('rulesFor', { providerV: 2, snapshot, controls: desk.id, event: '办理交接', stage: '受理' }).items;
      assert.equal(rows.length, 2);
      for (const row of rows) assert.deepEqual(row.context.conditions.外包装.unseen, [unconfirmed]);
      return rows.map(({ rule }) => ({ when: rule.when.外包装, returns: rule.effect.returns }))
        .sort((a, b) => a.when.localeCompare(b.when));
    };
    const deskBefore = deskView(old.snapshot);
    const deskAfter = deskView(current.snapshot);
    assert.deepEqual(deskBefore, deskAfter);
    assert.equal(deskAfter.find(row => row.when === '破损').returns, '先查验');
    const narrow = send('resolve', { providerV: 2, target: 'visitor', snapshot: other.snapshot, refs: [currentObject.ref] });
    assert.equal(narrow.items.length, 0);
    assert.equal(narrow.coverage.state, 'limited');
    const oldSelection = { providerV: 2, snapshot: old.snapshot, refs: [oldObject.ref, oldName.items[0].ref], pageSize: 1 };
    const paged = send('resolve', oldSelection);
    assert.ok(paged.nextCursor);
    const diff = send('diff', { providerV: 2, snapshot: current.snapshot, left: old.snapshot, right: current.snapshot,
      subject: currentObject.id, question: '收件条件有什么变化', inputs: {} });
    const history = send('history', { providerV: 2, snapshot: current.snapshot, subject: currentObject.id, range: {} });
    const revoked = { ...readerBinding, targets: [
      { ...readerBinding.targets[0], withdrawn: [currentObject.id] }, readerBinding.targets[1],
    ] };
    writeFileSync(bindingFile, JSON.stringify(revoked));
    const afterRevocation = send('resolve', { providerV: 2, snapshot: old.snapshot, refs: [oldObject.ref] });
    assert.ok(JSON.stringify(afterRevocation).includes('limited'));
    assert.equal(afterRevocation.items.length, 0);
    assert.equal(send('resolve', { ...oldSelection, cursor: paged.nextCursor }, 4).status, 'version_mismatch');
    writeFileSync(bindingFile, JSON.stringify(readerBinding));

    const handoff = await suiteHandoff({ access, published, suite, snapshot: current.snapshot, send });
    const observations = [
      { kind: 'workspace_task', tasks: [first.task, second.task], revisions: [adopted.revision, latest.revision] },
      { kind: 'git_reconciliation', approvals, retainedManualPage: manualPath },
      { kind: 'workspace_reading', mode: doctor.enterprise.reading.mode, snapshot: opened.snapshot },
      { kind: 'standalone_sqlite_readback', snapshots: [old.snapshot, current.snapshot], outcomes: [before, after],
        unchanged, unresolved: unconfirmed, deskBefore, deskAfter, invalidSnapshot: wrongVersion.status,
        unauthorizedTarget: deniedTarget.status, revoked: statusFor(afterRevocation) },
      { kind: 'professional_handoff', productCorrected: handoff.product.corrected, designCorrected: handoff.design.corrected },
    ];
    return { mode: 'local', status: 'ok', scope: 'synthetic', observations, handoff, review: rejected,
      knowledge: { first: adopted, latest }, snapshot: { first: old.snapshot, latest: current.snapshot },
      views: { old: statusFor(oldName), latest: statusFor(currentName), history: statusFor(history), successors: statusFor(successors),
        diff: statusFor(diff), restricted: statusFor(narrow), revoked: statusFor(afterRevocation) },
      contents: { first: before, latest: after, unchanged, exception } };
  } finally {
    renameSync(archived[0][1], archived[0][0]);
  }
}

async function suiteHandoff({ access, published, suite, snapshot, send }) {
  const one = (name) => send('resolve', { providerV: 2, snapshot, names: [name] }).items[0].id;
  const counter = one('窗口交接'), hold = one('临时收存'), gate = one('办理交接');
  const owner = '原任务值班负责人';
  const scope = [[counter, '包含'], [hold, '不包含']].map(([use, state]) => ({ use, state, owner,
    reason: '本次只改窗口交接', uses: [gate], decision: 'scope/' + use }));
  const changes = [{ kind: '改动', item: counter, from: '现行窗口', to: '重做窗口界面' }];
  const principal = { at: '2026-06-01', scope, changes, readerScope: 'desk-reader',
    decisions: scope.map(row => ({ id: row.decision, item: row.use, authority: owner, choice: row.state,
      scope: row.use, from: '2026-01-01', kind: 'approved' })) };
  const registrations = new Map(), observations = new Map();
  const tasks = new Set(['product-desk', 'design-desk']);
  const run = await openSuiteReader({ installation: access, readingRoot: published,
    authorize: (id, task) => id === target && tasks.has(task) && {
      ...principal, task, registration: registrations.get(task), actuals: observations.get(task),
    } || undefined });
  function request(task, op, more = {}) {
    return run({ v: 'kb.consume/2', requestId: task + '-' + op, target, task, op,
      goal: '窗口交接改动保留外包装的例外', scope, changes, ...more });
  }
  const facts = { 外包装: '破损' };
  function verify(task, filename, data, stage = 'artifact', expectedAttachments) {
    const path = join(suite, filename);
    writeFileSync(path, JSON.stringify(data, null, 2));
    const content = readFileSync(path, 'utf8');
    const digest = checksum(content);
    observations.set(task, [{ stage, digest, revision: digest, where: filename, author: '专业写作员', purpose: 'regression', attachments: expectedAttachments }]);
    return request(task, stage === 'receive' ? 'receive' : 'verify', {
      ...(stage !== 'receive' && { stage }), values: facts, actual: { content, revision: digest, purpose: 'regression' },
    });
  }
  let product;
  for (const task of tasks) {
    const prepared = request(task, 'prepare');
    assert.ok(prepared.registration, JSON.stringify({ status: prepared.status, gaps: prepared.gaps }));
    const references = prepared.registration.rules;
    assert.deepEqual(prepared.registration.scope.filter(row => row.state === '包含').map(row => row.use), [counter]);
    const flagged = references.find(row => row.when?.外包装 === '破损');
    assert.ok(flagged && flagged.applies_to.includes(counter), JSON.stringify(references));
    assert.ok(!flagged.applies_to.includes(hold), 'separate use cannot inherit the exception');
    registrations.set(task, prepared.registration);
    const statements = references.filter(row => row.when?.外包装).map(row => {
      const selected = row.when.外包装 === '破损';
      const point = Object.fromEntries(['event', 'stage', 'time_basis', 'zone'].filter(key => row[key]).map(key => [key, row[key]]));
      const conditions = { all: [row.within, row.when, { ...point, use: row.applies_to }].filter(Boolean) };
      return { id: row.id, ref: row.ref, use: counter, where: '回归交接/' + row.when.外包装,
        conditions, purpose: 'regression', reason: selected ? '破损外包装适用' : '本次不是完好外包装',
        disposition: selected ? 'use' : 'exclude', results: selected ? [{ slot: 'returns', value: '先查验', basis: [row.ref] }] : [] };
    });
    const { knowledge, scope: preparedScope, changes: preparedChanges, items } = prepared.registration;
    const complete = { knowledge, scope: preparedScope, changes: preparedChanges, items, statements };
    const omitted = { ...complete, statements: statements.filter(row => row.ref !== flagged.ref) };
    if (task === 'product-desk') {
      const missing = verify(task, 'product-omits-exception.json', omitted, 'input');
      assert.equal(missing.check.usable, false, JSON.stringify(missing.check));
      assert.ok(missing.check.lost.some(row => row.where.includes(flagged.ref)), JSON.stringify(missing.check));
      const fixed = verify(task, 'product-corrected.json', complete, 'input');
      assert.equal(fixed.check.usable, true, JSON.stringify(fixed.check));
      product = { omitted: missing.check.lost, corrected: fixed.check.usable };
    } else {
      const swapped = { ...complete, statements: statements.map(row => ({ ...row,
        results: row.results.map(result => ({ ...result, value: '常规签收' })),
      })) };
      const wrong = verify(task, 'design-wrong-result.json', swapped);
      assert.ok(wrong.check.purposes.some(row => row.state === 'contrary'), JSON.stringify(wrong.check));
      const approved = verify(task, 'design-artifact.json', complete);
      assert.equal(approved.check.usable, true, JSON.stringify(approved.check));
      const missing = verify(task, 'design-received-without-exception.json', omitted, 'receive');
      assert.equal(missing.check.usable, false, JSON.stringify(missing.check));
      assert.ok(missing.check.lost.some(row => row.where.includes(flagged.ref)), JSON.stringify(missing.check));
      const attachment = 'design-window-appendix.txt';
      writeFileSync(join(suite, attachment), '核对破损包裹须先查验。');
      const retained = verify(task, 'design-no-appendix.json', complete, 'receive',
        [{ id: 'window-note', where: attachment, revision: '1', digest: checksum(readFileSync(join(suite, attachment))) }]);
      assert.equal(retained.check.usable, false);
      assert.equal(retained.check.observed, undefined);
      const received = verify(task, 'design-received-corrected.json', complete, 'receive');
      assert.equal(received.check.usable, true, JSON.stringify(received.check));
      assert.equal(request('unbound-design', 'prepare').status, 'denied');
      return { product, design: { missing: missing.check.lost, corrected: received.check.usable } };
    }
  }
}
