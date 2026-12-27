import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { packageAccess } from '../scripts/package-access.mjs';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => JSON.stringify(value, (_, part) => part && typeof part === 'object' && !Array.isArray(part) ?
  Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part);
const manifestDigest = rows => hash(canonical(rows.map(row => canonical([row.id, row.where, row.revision, row.digest])).sort()));
const goal = '新增自助领用';
const target = 'office';
const task = 'design';
const use = 'scenario.kiosk';
const cap = 'cap.issue';
const point = { controls: cap, event: '发放', stage: '受理', time_basis: '业务日', zone: 'Asia/Shanghai' };
const book = 'evidence.book';
const rule = 'rule.kiosk';
const claim = rule + '/record@1';
const scope = { use, owner: '设备主管', state: '包含', reason: '原任务确认', uses: [cap] };
const change = { kind: '入口', item: '自助柜', from: '无', to: '新增' };
const conditions = { all: [{ channel: '自助' }, { event: point.event, stage: point.stage,
  time_basis: point.time_basis, zone: point.zone, use: [use] }] };
const draft = readFileSync(new URL('./fixtures/natural-office.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const withoutNotify = draft.replace('，随后发出复核提醒', '');
const alternative = draft.replace('把签收凭证写入电子台账，随后发出复核提醒', '先保存电子签收记录，再发送提示给复核人');

// The first fixture takes only readable bytes. Its observation has no rule refs or slot values.
function observe(body, attachments) {
  const coverage = [];
  const items = [];
  const fragments = [
    ['scope', '范围包含自助领用', 'assertion'], ['change', '新增自助柜入口', 'assertion'],
    ['scope', '范围排除自助领用', 'assertion'], ['extra', '另新增夜间入口', 'assertion'],
    ['receipt', '把签收凭证写入电子台账', 'assertion'], ['receipt', '先保存电子签收记录', 'assertion'],
    ['receipt', '只保留纸质签条', 'assertion'], ['notify', '发出复核提醒', 'assertion'],
    ['notify', '发送提示给复核人', 'assertion'], ['issue', '夜班开放仍需设备主管决定', 'assertion'],
    ['issue', '夜班开放已获准', 'assertion'], ['citation', '参照设备领用办法的提醒条款', 'citation'],
    ['extra-issue', '提前开放已获准', 'assertion'],
  ];
  for (const source of [{ content: body, coverage: 'complete' }, ...attachments]) {
    coverage.push({ attachment: source.id, state: source.coverage });
    if (source.content === undefined) continue;
    let offset = 0;
    for (const line of source.content.split('\n')) {
      for (const [id, text, kind] of fragments) if (line.includes(text)) {
        items.push({ id: `${source.id ?? 'body'}/${id}`, where: `第 ${offset + 1} 字符起`, attachment: source.id,
          offset, quote: line, conditions: line.includes('自助领用受理时') ? ['自助领用受理时'] : [],
          effects: [{ kind, text }], unresolved: id === 'issue' && text.includes('仍需') ? [text] :
            id === 'notify' && line.includes('仍待主管决定') ? ['仍待主管决定'] : [] });
      }
      offset += line.length + 1;
    }
  }
  return { revision: 'read-1', coverage, items };
}

test('natural artifacts use the same installed consumption and custody checks as structured artifacts', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kb-natural-')));
  t.after(() => rmSync(base, { force: true, recursive: true, maxRetries: 3 }));
  const [workspace, access, k, hooks, suite] = ['W', 'A', 'K', 'hooks', 'suite'].map(name => join(base, name));
  for (const dir of [workspace, access, k, hooks, suite, join(k, 'kb')]) mkdirSync(dir);
  const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
  for (const [archive, path] of [[packageWorkspace(join(base, 'workspace-package')), workspace],
    [packageAccess(join(base, 'access-package')), access]]) execFileSync(tar, ['-xf', archive, '-C', path]);
  const load = root => import(pathToFileURL(join(root, 'kit', 'api', 'access.mjs')).href);
  const workspaceApi = await load(workspace);
  const accessApi = await load(access);
  const versions = [join(workspace, 'kit/version.json'), join(access, 'release.json')].map(path => JSON.parse(readFileSync(path)));
  assert.deepEqual(versions.map(row => row.role), ['workspace', 'access']);
  assert.equal(versions[0].source.fingerprint, versions[1].source.fingerprint);

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileSync('git.exe', ['-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false',
    '-c', 'core.autocrlf=false', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
  { cwd: k, env: { ...env, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' });
  const validity = { from: '2026-01-01', until: '2027-01-01' };
  const decision = { id: 'decision.kiosk', type: 'Decision', name: '确认设备办法', authority: '设备主管',
    scope: '设备领用', status: 'approved', authorizes: [claim], slots: ['receipt', 'notify'], applies_to: use,
    evidence: [book], ...validity };
  const requirement = { id: rule, type: 'BusinessRule', name: '自助签收与复核', format: 'kb.record/2', ...point,
    applies_to: use, scope: decision.scope, evidence: [book], stateless: '按受理核对', claims: [{
      id: 'record', rev: 1, kind: 'requirement', text: '自助领用受理后写电子记录并提醒复核',
      scope: decision.scope, when: { channel: '自助' }, effect: { receipt: '电子', notify: true }, evidence: [book],
      valid: validity, approval: { authority: decision.id, scope: decision.scope, from: validity.from },
    }] };
  const writeRecord = row => writeFileSync(join(k, 'kb', row.id + '.md'), '---\n' + JSON.stringify(row) + '\n---\n');
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  for (const row of [
    { id: cap, type: 'Capability', name: '设备领用', evidence: [book] },
    { id: use, type: 'Scenario', name: '自助领用', evidence: [book],
      links: [{ id: 'issue', rel: 'uses', to: cap, evidence: [book] }] },
    { id: book, type: 'Evidence', name: '设备领用办法', location: '发放办法第 3 条', evidence: [] },
    requirement, decision,
  ]) writeRecord(row);
  const seal = name => {
    git('add', '--', 'kb');
    git('commit', '-qm', name);
    return JSON.parse(execFileSync(process.execPath, [join(workspace, 'kit/cli/kb-index.mjs')], { cwd: base,
      input: JSON.stringify({ target, audience: 'suite', root: k, ref: 'refs/heads/main', output: join(base, name + '.sqlite') }),
      encoding: 'utf8' }));
  };
  const original = seal('original');
  writeRecord({ ...requirement, claims: [{ ...requirement.claims[0], effect: { receipt: '纸质', notify: true } }] });
  const latest = seal('latest');
  const offline = { ...requirement, id: 'rule.offline', name: '离线时核对台账', claims: [{ ...requirement.claims[0],
    id: 'audit', text: '离线时核对台账', when: { offline: true }, effect: { audit: true },
    approval: { ...requirement.claims[0].approval, authority: 'decision.offline' } }] };
  writeRecord(requirement);
  writeRecord(offline);
  writeRecord({ ...decision, id: 'decision.offline', authorizes: ['rule.offline/audit@1'], slots: ['audit'] });
  const withOffline = seal('offline');
  for (const row of [requirement, offline]) writeRecord({ ...row, claims: row.claims.map(clause =>
    ({ ...clause, approval: undefined, kind: 'implementation' })) });
  const withImplementation = seal('implementation');
  renameSync(k, join(base, 'disconnected'));
  const activate = (root, version = original, options = {}) => writeFileSync(join(root, 'kb.reading.json'), JSON.stringify({
    format: 2, cursorKey: '1'.repeat(64), targets: [{ id: target, audience: 'suite', current: version.snapshot,
      snapshots: [original, latest, withOffline, withImplementation].map(row =>
        ({ snapshot: row.snapshot, path: row.output, knownAt: row.knownAt })), ...options }],
  }));
  activate(workspace);
  activate(access);

  let bound;
  const send = () => assert.fail('定向专业任务无需旧读取');
  send.binding = (id, key) => id === target && key === task ? bound : undefined;
  const writer = workspaceApi.assemble(send, workspaceApi.installationV2(workspace));
  const reader = accessApi.assemble(send, accessApi.installationV2(access));
  const request = { v: 'kb.consume/2', requestId: 'design', task, target, goal, scope: [], changes: [] };
  const binding = { task, at: '2026-04-01', readerScope: 'design-review', canReview: true, scope: [scope],
    changes: [change], points: [{ ...point, use, values: { channel: '自助' } }] };
  bound = binding;
  const prepared = writer({ ...request, op: 'prepare' });
  assert.equal(prepared.status, 'ok', JSON.stringify(prepared));
  assert.equal(prepared.registration.rules[0].stage, '受理');
  const ref = prepared.registration.rules[0].ref;
  for (const run of [writer, reader]) {
    const read = run({ providerV: 2, requestId: 'point', target, op: 'rulesFor', snapshot: original.snapshot,
      controls: point.controls, event: point.event, stage: point.stage, uses: [use] });
    assert.equal(read.status, 'ok', JSON.stringify(read));
    assert.ok(read.items.some(row => row.member.ref === ref));
  }
  const issue = { id: 'night', topic: '夜班开放', scope: use, disposition: 'pending', clauses: [ref], basis: ref,
    version: original.revision, reason: '待设备主管决定', unresolved: ['夜班开放'], options: ['开放', '暂缓'],
    owner: '设备主管', affects: ['开放时段'] };
  binding.registration = { ...prepared.registration, items: [issue] };

  function correspondence(observation) {
    const rows = observation.items.flatMap(item => {
      const [effect] = item.effects;
      const position = { item: item.id, effect: 0, reason: '对应原文这处具体表达', contrast: '改为窗口领用时需单独核对' };
      if (effect.kind === 'citation') return [];
      switch (item.id.split('/').at(-1)) {
        case 'scope': return [{ ...position, kind: 'scope', value: effect.text.includes('排除') ? { ...scope, state: '不包含' } : scope }];
        case 'change': return [{ ...position, kind: 'change', value: change }];
        case 'extra': return [{ ...position, kind: 'change', value: { ...change, item: '夜间入口' } }];
        case 'issue': return [{ ...position, kind: 'issue', value: effect.text.includes('已获准') ?
          { ...issue, disposition: 'use', choice: '开放', decision: 'draft-signature', unresolved: [] } : issue }];
        case 'extra-issue': return [{ ...position, kind: 'issue', value: { ...issue, id: 'early', topic: '提前开放',
          disposition: 'use', decision: 'early-decision', choice: '开放', reason: '主管已决定', unresolved: [] } }];
        case 'receipt': return [{ ...position, kind: 'rule', ref, use, slot: 'receipt', conditions,
          value: effect.text.includes('纸质') ? '纸质' : '电子' }];
        case 'notify': return [{ ...position, kind: 'rule', ref, use, slot: 'notify', conditions, value: true }];
        default: return [];
      }
    });
    return { observationRevision: observation.revision, observationDigest: hash(canonical(observation)), rows };
  }

  let serial = 0;
  function material(stage, body, { attachment, structured, purpose = 'requirement' } = {}) {
    const revision = String(++serial);
    const where = `${stage}-${revision}.md`;
    const path = join(suite, where);
    writeFileSync(path, structured ? JSON.stringify({ ...structured, body }) : body);
    const bytes = readFileSync(path);
    const attachments = [];
    if (attachment) {
      const file = join(suite, 'annex-' + revision + '.txt');
      writeFileSync(file, attachment);
      const annex = readFileSync(file);
      attachments.push({ id: 'annex', where: '交付附表／签收方式', revision, digest: hash(annex),
        content: annex.toString('utf8'), contentDigest: hash(annex), coverage: 'complete' });
    }
    const actual = { revision, purpose, content: bytes.toString('utf8'), attachments };
    const record = { stage, revision, purpose: actual.purpose, digest: hash(bytes), where, author: '方案作者',
      attachments: attachments.map(({ content, coverage, contentDigest, ...identity }) =>
        ({ ...identity, readable: { coverage, contentDigest } })) };
    const observationPath = join(suite, `observation-${revision}.json`);
    writeFileSync(observationPath, JSON.stringify(observe(structured ? JSON.parse(actual.content).body : actual.content, attachments)));
    const observation = JSON.parse(readFileSync(observationPath));
    const review = { kind: 'natural', stage, revision, digest: record.digest, attachmentsDigest: manifestDigest(record.attachments),
      reviewer: '原件复读者', readerScope: binding.readerScope, observation, correspondence: correspondence(observation) };
    return { record, review, actual };
  }

  function setActuals(materials, additions = {}) {
    bound = { ...binding, actuals: materials.map(row => row.record), reviews: materials.map(row => row.review), ...additions };
  }
  const verify = (row, run = reader) => run({ ...request, op: 'verify', stage: row.record.stage, actual: row.actual });
  const receive = row => reader({ ...request, op: 'receive', actual: row.actual });
  const assertUsable = result => assert.equal(result.check?.usable, true,
    JSON.stringify(result.check ?? { status: result.status, gaps: result.gaps }));

  await t.test('reads ordinary prose and equivalent phrasing through the two installed roles', () => {
    const input = material('input', draft);
    const artifact = material('artifact', alternative);
    setActuals([input, artifact]);
    for (const answer of [verify(input, writer), verify(artifact)]) {
      assertUsable(answer);
      assert.deepEqual(answer.check.purposes.map(row => row.slot).sort(), ['notify', 'receipt']);
      assert.ok(answer.check.purposes.every(row => row.source === 'natural' && row.where.includes('原文第')));
    }
    const product = material('artifact', withoutNotify);
    setActuals([product], { formal: [{ id: 'product-signoff', ref, use, slot: 'receipt', purpose: 'requirement' }] });
    assertUsable(verify(product));
  });

  await t.test('distinguishes missing actions, citations, false locations, and unauthorized decisions', () => {
    const missing = material('artifact', withoutNotify + '\n参照设备领用办法的提醒条款。\n');
    setActuals([missing]);
    const omitted = verify(missing);
    assert.ok(omitted.check.lost.some(row => row.where.endsWith('/notify')));

    const citation = missing.review.observation.items.find(item => item.id.endsWith('/citation'));
    const ruleRow = missing.review.correspondence.rows.find(row => row.kind === 'rule');
    missing.review.correspondence.rows.push({ ...ruleRow, item: citation.id, slot: 'notify', value: true });
    assert.equal(verify(missing).check.usable, false);
    assert.ok(!verify(missing).check.purposes.some(row => row.slot === 'notify'));

    const forged = material('artifact', draft);
    const item = forged.review.observation.items.find(item => item.id.endsWith('/notify'));
    item.offset += 1;
    forged.review.correspondence.observationDigest = hash(canonical(forged.review.observation));
    setActuals([forged]);
    const wrongSite = verify(forged);
    assert.equal(wrongSite.check.usable, false);
    assert.ok(!wrongSite.check.lost.some(row => row.where.endsWith('/notify')));
    assert.ok(wrongSite.check.review.some(row => row.question.includes('重新定位')));

    const closed = material('artifact', draft.replace('夜班开放仍需设备主管决定', '夜班开放已获准'));
    setActuals([closed]);
    assert.ok(verify(closed).check.closed.some(row => row.where.includes(closed.record.where)));

    const wrongRef = material('artifact', draft);
    wrongRef.review.correspondence.rows.find(row => row.slot === 'notify').ref = ref.replace(/@1$/, '@999');
    setActuals([wrongRef]);
    assert.equal(verify(wrongRef).check.usable, false);
    assert.ok(!verify(wrongRef).check.purposes.some(row => row.slot === 'notify'));
  });

  await t.test('keeps an unmentioned rule with unknown applicability and observed unresolved effects open', () => {
    activate(access, withOffline);
    try {
      bound = { ...binding, registration: undefined };
      const taskRead = reader({ ...request, op: 'prepare' });
      const current = taskRead.registration.rules.find(row => row.ref.includes('/rule.kiosk/'))?.ref;
      assert.equal(taskRead.registration.rules.length, 2);
      assert.ok(current);
      const row = material('artifact', draft.replace('夜班开放仍需设备主管决定。', ''));
      for (const match of row.review.correspondence.rows.filter(row => row.kind === 'rule')) match.ref = current;
      setActuals([row], { registration: taskRead.registration });
      const unknown = verify(row);
      assert.equal(unknown.check.usable, false);
      assert.deepEqual(unknown.check.lost, []);
      assert.ok(unknown.check.limited.some(row => row.includes('实际输入')));
      assert.ok(unknown.check.purposes.some(row => row.slot === 'receipt' && row.state === 'supported'));
      setActuals([row], { registration: taskRead.registration, points: [{ ...point, use, values: { channel: '自助', offline: false } }] });
      assertUsable(verify(row));
    } finally {
      activate(access);
    }

    const row = material('artifact', draft.replace('发出复核提醒', '发出复核提醒仍待主管决定'));
    setActuals([row]);
    const undecided = verify(row);
    assert.equal(undecided.check.usable, false);
    assert.ok(!undecided.check.purposes.some(row => row.slot === 'notify' && row.state === 'supported'));
    assert.ok(undecided.check.review.some(row => row.question.includes('未决事项')));
    row.review.correspondence.rows.find(row => row.slot === 'notify').disposition = 'pending';
    const preserved = verify(row);
    assert.ok(!preserved.check.review.some(row => row.question.includes('未决事项')));
    assert.ok(preserved.check.purposes.some(row => row.slot === 'notify' && row.state === 'limited'));
  });

  await t.test('binds the frozen observation, the current reader, and the original purpose', () => {
    const row = material('artifact', draft);
    setActuals([row], { canReview: false });
    assert.equal(verify(row).check.usable, false);
    setActuals([row], { readerScope: 'reader-after-change' });
    assert.equal(verify(row).check.usable, false);
    setActuals([row], { points: [] });
    const assertedInput = reader({ ...request, op: 'verify', stage: 'artifact', actual: row.actual,
      values: { channel: '自助' } });
    assert.equal(assertedInput.check.usable, false);
    assert.deepEqual(assertedInput.check.lost, []);
    row.review.reviewer = row.record.author;
    setActuals([row]);
    assert.equal(verify(row).check.usable, false);
    row.review.reviewer = '原件复读者';
    setActuals([row]);
    assertUsable(verify(row));
    const spoofed = { ...row, actual: { ...row.actual, purpose: 'impact' } };
    assert.equal(verify(spoofed).check.observed, undefined);
    row.review.observation.revision = 'rewritten';
    row.review.correspondence.observationRevision = 'rewritten';
    assert.equal(verify(row).check.usable, false);
    bound = undefined;
    assert.equal(verify(row).status, 'denied');
  });

  await t.test('checks body and appendix conflicts, manifest changes, and attachment rights', () => {
    const contradicts = material('artifact', draft, { attachment: '自助领用受理时，只保留纸质签条。' });
    setActuals([contradicts]);
    const conflict = verify(contradicts);
    assert.ok(conflict.check.changed.some(row => row.before?.includes(contradicts.record.where) &&
      row.after?.includes('交付附表')));

    const agreeing = material('artifact', draft, { attachment: '自助领用受理时，先保存电子签收记录。' });
    setActuals([agreeing]);
    assertUsable(verify(agreeing));
    const changed = structuredClone(agreeing);
    const replacement = material('artifact', draft, { attachment: '自助领用受理时，只保留纸质签条。' });
    changed.actual.attachments = replacement.actual.attachments;
    changed.record.attachments = replacement.record.attachments;
    setActuals([changed]);
    assert.equal(verify(changed).check.usable, false);
    assert.equal(verify(changed).check.observed.digest, agreeing.record.digest);
    assert.notEqual(verify(changed).check.observed.assemblyDigest, verifyWith(agreeing).check.observed.assemblyDigest);

    const unreadable = structuredClone(agreeing);
    delete unreadable.record.attachments[0].readable;
    const limited = verifyWith(unreadable);
    assert.equal(limited.check.usable, false);
    assert.doesNotMatch(JSON.stringify(limited.check), /交付附表|纸质签条|先保存电子签收记录/);

    const clipped = structuredClone(agreeing);
    const fragment = clipped.actual.attachments[0];
    fragment.content = '自助领用受理时，';
    fragment.contentDigest = hash(fragment.content);
    fragment.coverage = 'partial';
    clipped.record.attachments[0].readable = { contentDigest: fragment.contentDigest, coverage: fragment.coverage };
    const partial = verifyWith(clipped);
    assert.equal(partial.check.usable, false);
    assert.deepEqual(partial.check.lost, []);

    function verifyWith(row) { setActuals([row]); return verify(row); }
  });

  await t.test('selects the matching attachment receipt and merges independent evidence by location', () => {
    const old = material('artifact', draft, { attachment: '自助领用受理时，柜机会把签收凭证写入电子台账。' });
    const latest = material('artifact', draft, { attachment: '范围包含自助领用。\n自助领用受理时，先保存电子签收记录。' });
    latest.record.revision = latest.actual.revision = latest.review.revision = old.record.revision;
    for (const actuals of [[old.record, latest.record], [latest.record, old.record]]) {
      setActuals([latest], { actuals, reviews: [old.review, latest.review] });
      assertUsable(verify(latest));
    }
    setActuals([latest], { actuals: [old.record, latest.record], reviews: [old.review] });
    assert.equal(verify(latest).check.usable, false);

    const second = { ...structuredClone(latest.review), reviewer: '检查复读者' };
    setActuals([latest], { reviews: [latest.review, second] });
    assertUsable(verify(latest));

    const conflict = material('artifact', withoutNotify, { attachment: '范围排除自助领用。' });
    const primary = structuredClone(conflict.review);
    const annex = structuredClone(conflict.review);
    primary.reviewer = '正文复读者';
    annex.reviewer = '附表复读者';
    primary.observation.coverage = primary.observation.coverage.filter(row => !row.attachment);
    primary.observation.items = primary.observation.items.filter(row => !row.attachment);
    annex.observation.coverage = annex.observation.coverage.filter(row => row.attachment);
    annex.observation.items = annex.observation.items.filter(row => row.attachment);
    for (const review of [primary, annex]) review.correspondence = correspondence(review.observation);
    setActuals([conflict], { reviews: [primary, annex] });
    const disputed = verify(conflict);
    assert.ok(disputed.check.changed.some(row => row.before?.includes(conflict.record.where) && row.after?.includes('交付附表')));
    assert.ok(disputed.check.lost.some(row => row.where.endsWith('/notify')));

    const portions = ['夜班甲区', '夜班乙区'];
    const split = material('artifact', draft.replace('夜班开放仍需设备主管决定', '夜班甲区，夜班开放仍需设备主管决定'),
      { attachment: '夜班乙区，夜班开放仍需设备主管决定。' });
    for (const row of split.review.correspondence.rows.filter(row => row.kind === 'issue')) {
      row.value = { ...row.value, scope: row.item.startsWith('annex/') ? portions[1] : portions[0] };
    }
    setActuals([split], { ranges: { [use]: portions } });
    assertUsable(verify(split));
  });

  const structuredDraft = () => ({ ...binding.registration, statements: [{ id: 'design', ref, use, where: '结构化逐项声明',
    purpose: 'requirement', disposition: 'use', reason: '登记要求', conditions,
    results: [{ slot: 'receipt', value: '电子', basis: [ref] }, { slot: 'notify', value: true, basis: [ref] }] }] });

  await t.test('old structured payloads still work and a mixed document checks the actual body', () => {
    const structured = structuredDraft();
    delete structured.rules;
    const content = JSON.stringify(structured);
    const legacy = material('artifact', content);
    setActuals([legacy], { reviews: [] });
    assertUsable(verify(legacy));
    const older = material('artifact', draft);
    setActuals([legacy, older], { reviews: [older.review] });
    assertUsable(verify(legacy));
    const mixed = material('artifact', draft.replace('把签收凭证写入电子台账', '只保留纸质签条'), { structured });
    setActuals([mixed]);
    const result = verify(mixed);
    assert.equal(result.check.usable, false);
    assert.ok(result.check.changed.some(row => row.before === '结构化逐项声明' && row.after.includes(mixed.record.where)));
  });

  await t.test('bounds later differences after a partial earlier fault and matches repairs across formats', () => {
    const input = material('input', draft);
    const wrong = material('artifact', draft.replace('把签收凭证写入电子台账', '只保留纸质签条'),
      { attachment: '归档打包的附表。' });
    const delivered = material('delivery', withoutNotify);
    const good = material('receive', draft);
    const history = new Map([input, wrong, delivered].map(row => [row.record.stage, row.actual]));
    history.set('artifact', { ...wrong.actual, attachments: wrong.actual.attachments.map(({ content, contentDigest, ...manifest }) =>
      ({ ...manifest, coverage: 'unreadable' })) });
    setActuals([input, wrong, delivered, good], { readActual: stage => history.get(stage) });
    const initial = receive(good).check.handoff;
    assert.equal(initial.stages[1].state, 'difference');
    assert.ok(initial.firstDifferences.some(row => row.stage === 'artifact' && row.slot === 'receipt'));
    assert.deepEqual(initial.firstDifferences.find(row => row.where.endsWith('/notify')).interval,
      { after: 'input', atOrBefore: 'delivery' });

    const partial = structuredDraft();
    partial.statements[0].results.pop();
    const oldInput = material('input', JSON.stringify(partial));
    const added = material('artifact', draft + '\n另新增夜间入口。\n');
    const correctDelivery = material('delivery', draft);
    const stages = [oldInput, added, correctDelivery, good];
    setActuals(stages, { reviews: stages.slice(1).map(row => row.review),
      readActual: stage => stages.find(row => row.record.stage === stage)?.actual });
    const recovered = receive(good);
    assertUsable(recovered);
    assert.ok(recovered.check.handoff.firstDifferences.some(row => row.stage === 'input' &&
      row.where.endsWith('/notify') && row.recovered));
    assert.ok(recovered.check.handoff.firstDifferences.some(row => row.stage === 'artifact' &&
      row.reason === '新增或改变的改动项' && row.recovered));
  });

  await t.test('retains and recovers earlier omissions, contrary values, and extra decisions at actual receipt', async t => {
    const missing = structuredDraft();
    missing.statements = [];
    const contrary = structuredDraft();
    contrary.statements[0].results[0].value = '纸质';
    const extra = draft + '\n提前开放已获准。\n';
    const good = material('receive', draft);
    const delivery = material('delivery', draft);
    const decisions = [{ id: 'early-decision', item: 'early', choice: '开放', disposition: 'use', scope: use,
      kind: 'approved', authority: '设备主管', from: validity.from }];
    for (const row of [
      { name: 'missing clause', earlier: material('input', JSON.stringify(missing)), structured: true,
        wrong: draft.replace(/^自助领用受理时.*$/m, '') },
      { name: 'contrary value', earlier: material('input', JSON.stringify(contrary)), structured: true,
        wrong: draft.replace('把签收凭证写入电子台账', '只保留纸质签条') },
      { name: 'extra decision', earlier: material('artifact', extra), wrong: extra },
    ]) await t.test(row.name, () => {
      const verifyReceipt = actual => {
        const stages = [row.earlier, delivery, actual];
        setActuals(stages, { decisions, reviews: (row.structured ? stages.slice(1) : stages).map(item => item.review),
          readActual: stage => stages.find(item => item.record.stage === stage)?.actual });
        return receive(actual);
      };
      const repaired = verifyReceipt(good);
      const early = result => result.check.handoff.firstDifferences.filter(item => item.stage === row.earlier.record.stage);
      assert.ok(early(repaired).length);
      assert.ok(early(repaired).every(item => item.recovered), JSON.stringify(early(repaired)));
      assertUsable(repaired);
      const persists = verifyReceipt(material('receive', row.wrong));
      assert.equal(persists.check.usable, false);
      assert.equal(early(persists).length, early(repaired).length);
      assert.ok(early(persists).every(item => !item.recovered), JSON.stringify(early(persists)));
    });
  });

  await t.test('regression use keeps an omitted implementation pending until its inputs exclude it', () => {
    activate(access, withImplementation);
    try {
      bound = { ...binding, registration: undefined };
      const { registration } = reader({ ...request, op: 'prepare' });
      assert.deepEqual(registration.rules.map(row => row.kind), ['implementation', 'implementation']);
      const current = registration.rules.find(row => row.ref.includes('/rule.kiosk/')).ref;
      const row = material('artifact', draft.replace('夜班开放仍需设备主管决定。', ''), { purpose: 'regression' });
      for (const match of row.review.correspondence.rows.filter(row => row.kind === 'rule')) match.ref = current;
      setActuals([row], { registration });
      const unknown = verify(row);
      assert.ok(unknown.check.purposes.some(row => row.slot === 'receipt' && row.state === 'supported'));
      assert.equal(unknown.check.usable, false);
      assert.deepEqual(unknown.check.lost, []);
      assert.ok(unknown.check.limited.some(row => row.includes('实际输入')));
      setActuals([row], { registration, points: [{ ...point, use, values: { channel: '自助', offline: false } }] });
      assertUsable(verify(row));
      setActuals([row], { registration, points: [{ ...point, use, values: { channel: '自助', offline: true } }] });
      assert.ok(verify(row).check.lost.some(row => row.where.endsWith('/audit')));
    } finally {
      activate(access);
    }
  });

  await t.test('locates delivery loss, records recovery, and bounds differences with missing input', () => {
    const rows = ['input', 'artifact', 'delivery', 'receive'].map(stage => material(stage, stage === 'receive' ? withoutNotify : draft));
    const history = new Map(rows.map(row => [row.record.stage, row]));
    const readActual = stage => {
      const row = history.get(stage);
      if (row) return { ...row.actual, content: readFileSync(join(suite, row.record.where), 'utf8') };
    };
    setActuals(rows, { readActual });
    const lost = receive(rows[3]);
    assert.deepEqual(lost.check.handoff.stages.map(row => row.state), ['verified', 'verified', 'verified', 'difference']);
    assert.ok(lost.check.handoff.firstDifferences.some(row => row.stage === 'receive' && row.where.endsWith('/notify')));
    assert.equal(lost.check.usable, false);

    const early = material('artifact', withoutNotify);
    const good = material('receive', draft);
    history.set('artifact', early);
    history.delete('input');
    setActuals([rows[0], early, rows[2], good], { readActual });
    const repaired = receive(good);
    const first = repaired.check.handoff.firstDifferences.find(row => row.where.endsWith('/notify'));
    assert.deepEqual(first.interval, { after: null, atOrBefore: 'artifact' });
    assert.equal(first.recovered, true);
    assertUsable(repaired);

    activate(access, latest);
    assert.equal(receive(good).check.usable, false);
    activate(access, original, { withdrawn: [book] });
    assert.equal(receive(good).check.usable, false);
    assertUsable(verify(rows[0], writer));
    activate(access);
    assertUsable(receive(good));
  });
});
