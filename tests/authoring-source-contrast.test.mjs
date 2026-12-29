import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildProduct } from '../scripts/build.mjs';
import { test } from 'node:test';
import { library, open } from './fixtures/v311/author.mjs';

const source = name => readFileSync(new URL('../examples/enrollment/inputs/' + name, import.meta.url), 'utf8');

test('the first ordinary write compares source paths before any business exit is registered', async () => {
  const f = open(Object.fromEntries(['portal/actions.mjs', 'service/operations.py', 'notes/proposal.md']
    .map(name => [name, source(name)])), '梳理绑卡开通');
  const result = f.write({ type: 'Capability', name: '绑卡' },
    '## 申请\n绑卡成功后总会发起授权。\n依据 service/operations.py#L21-L23\n');
  assert.equal(result.body.result, 'saved', result.raw);
  const draft = f.run(['write', f.task, '--draft']);
  assert.ok(result.body.sourceContrast?.[0],
    `First receipt has no contrast. Draft reported ${draft.observations.length} observations and ${draft.options.length} registered-exit options.`);
  const [path, alternative] = result.body.sourceContrast[0].paths;
  assert.equal(path.returns, 'PENDING');
  assert.equal(alternative.returns, 'OPEN');
  assert.ok(result.body.sourceContrast[0].paths.some(row => row.returns === 'BINDING_REQUIRED'));
  assert.ok(path.conditions.some(guard => !guard.holds && guard.raw.includes("'REUSABLE'") && guard.at.lines === '18-18'));
  assert.ok(path.conditions.some(guard => !guard.holds && guard.raw.includes("'ACTIVE'")));
  assert.ok(path.operations.some(op => op.raw?.includes('grant.requested.v1') && op.at.lines === '22-22'));
  assert.ok(path.bindings.some(op => op.raw.includes('linkId') && op.at.lines === '14-14'));
  assert.equal(path.enumerable, undefined);

  const target = result.body.items.find(row => row.id === 'object').ref;
  const request = ['format: kb.prose/1', 'at: ' + f.at(), 'request: handled', 'target: ' + target, '',
    '## 回执', 'HANDLED 一定表示已同意。', '依据 service/operations.py#L32-L32'].join('\n');
  const handled = f.call(['write', f.task, '--request-file', '-', '--summary'], request, { KB_USE_CHECK_SUGGESTIONS: '0' });
  assert.equal(handled.body.result, 'saved', handled.raw);
  assert.equal(handled.body.reviewHint, undefined);
  assert.equal(handled.body.sourceContrast[0].paths.length, 2);
  const details = f.run(['write', f.task, '--recover', 'handled', '--section', '/sourceContrast']);
  assert.equal(details.writeDetails.section, '/sourceContrast');
  const variants = details.writeDetails.records[0].value.paths.filter(row => row.returns === 'HANDLED');
  assert.equal(variants.length, 3);
  assert.ok(variants.some(row => row.operations.some(op => op.raw?.includes("'OPEN'"))));
  assert.ok(variants.some(row => row.operations.some(op => op.raw?.includes("'REJECTED'"))));
  assert.ok(variants.some(row => !row.operations.some(op => op.op === 'write')));
  const snapshot = f.run(['write', f.task, '--draft']);
  const suggestion = snapshot.sourceContrast.find(row => row.paths.some(path => path.cited && path.returns === 'PENDING'));
  const selected = suggestion.paths.find(path => path.cited && path.returns === 'PENDING');
  const corrected = f.write({ replace: result.body.items.find(row => row.id === '申请').ref, reason: '按本地动作收窄适用条件' },
    '## 申请\n开通时绑定已激活，且正常取得的策略值不等于 REUSABLE，才会写 PENDING 并向本地列表追加授权请求。\n依据 ' +
      selected.ref + '\n\n## 待核 外部送达\n哪一方把列表里的请求送到授予方？\n依据 ' + suggestion.basis + '\n');
  assert.equal(corrected.body.result, 'saved', corrected.raw);
  assert.ok(corrected.body.items[0].evidence.length > 3);
  assert.match(corrected.body.items[0].after, /本地列表/);
  assert.equal(corrected.body.carries[0].status, 'recorded');
  assert.ok(!corrected.body.delta.some(row => row.after?.type === 'BusinessRule'));
  const reread = f.run(['review', f.task, '--section', '/working']);
  const questions = reread.review.records.find(row => row.key === 'questions').value;
  assert.ok(questions.some(row => row.state === 'open' && row.question.includes('外部送达')));
  const proposals = f.call(['prepare', f.task]);
  assert.match(proposals.body.gaps.join(' '), /没有可准备的候选/);

  const { assembleManagedWorkspace } = await f.load('api/managed-workspace');
  const inactive = () => ({ status: 'raw', reason: 'unavailable' });
  let canRead = true;
  const managed = assembleManagedWorkspace(f.workspace, undefined, { select: inactive, recheck: inactive },
    { conventionWorkspaceV: 1, grant(_pin, action) {
      return action === 'investigate' && !canRead ? undefined : { actor: 'author', scope: 'notes' };
    } });
  const allowed = await managed.draftWrite(f.task);
  assert.ok(allowed.sourceContrast.some(row => row.paths.some(path => path.returns === 'PENDING')));
  canRead = false;
  const limited = await managed.draftWrite(f.task);
  assert.equal(limited.sourceContrast, undefined);
});


test('shown enum paths compile through preview and apply without restating an outlet', async () => {
  const code = [
    'export function choose(lane) {',
    "  if (lane === 'north') return 'PAPER';",
    "  if (lane === 'south') return 'DIGITAL';",
    "  return 'REVIEW';",
    '}',
  ].join('\n');
  const f = open({ 'gate.mjs': code, 'desk.md': '# Collection\nCollection uses choose for pickup.\nSouth pickup uses choose.\nNorth pickup also uses choose.\n' }, 'Explain pickup receipts');
  const first = f.write({ type: 'Capability', name: 'choose', request: 'first' },
    '## 正常路径\nchoose 按入口取值选择凭证。\n依据 gate.mjs#L1-L4\n');
  assert.equal(first.body.result, 'saved', first.raw);
  const target = first.body.items.find(row => row.id === 'object').ref;
  const use = f.write({ type: 'Scenario', name: 'Collection' }, '## 用途\n门厅交付凭证。\n依据 desk.md#L2-L2\n用到 choose\n');
  assert.equal(use.body.result, 'saved', use.raw);
  const useRef = use.body.items.find(row => row.id === 'object').ref;
  const draft = f.run(['write', f.task, '--draft']);
  const paths = draft.sourceContrast.flatMap(contrast => contrast.paths);
  const north = paths.find(path => path.returns === 'PAPER');
  const south = paths.find(path => path.returns === 'DIGITAL');
  assert.deepEqual(north.enumerable, { when: { lane: 'north' }, returns: 'PAPER' });
  assert.deepEqual(south.enumerable, { when: { lane: 'south' }, returns: 'DIGITAL' });
  assert.equal(paths.find(path => path.returns === 'REVIEW').enumerable, undefined);
  const choose = path => ({
    id: path.enumerable?.when.lane ?? 'exclude', group: 'gate', op: 'select', at: draft.at,
    target: path.ref, controls: target, use: useRef, name: '凭证返回', scope: '门厅交付',
    stage: 'choose', stageBasis: ['gate.mjs#L1-L1'], basis: [path.returns === 'DIGITAL' ? 'desk.md#L3-L3' : 'desk.md#L2-L2'],
  });
  const preview = { request: 'choose-north-south', at: draft.at, mode: 'preview', intents: [choose(north), choose(south)] };
  const before = f.run(['write', f.task, '--request-file', '-'], preview);
  assert.deepEqual(before.items.map(item => item.status), ['preview', 'preview'], JSON.stringify(before.items));
  assert.equal(f.at(), draft.at);
  const applied = f.run(['write', f.task, '--request-file', '-'], { ...preview, mode: 'apply' });
  assert.equal(applied.result, 'saved', JSON.stringify(applied.items));
  assert.deepEqual(applied.items.map(row => row.after), ['lane = north 时返回 PAPER', 'lane = south 时返回 DIGITAL']);
  const rule = applied.delta.find(({ after }) => after?.type === 'BusinessRule').after;
  assert.deepEqual(rule.claims.map(row => [row.when.lane, row.effect.returns]).sort(), [['north', 'PAPER'], ['south', 'DIGITAL']]);
  assert.ok(rule.claims.every(row => row.support.shared.length === 1 && row.support.slots.returns[0].length === 1 && !row.approval));
  assert.ok(!rule.claims.some(row => row.effect.returns === 'REVIEW'));
  const sharedBefore = value => rule.claims.find(row => row.effect.returns === value).support.shared[0];
  assert.equal(sharedBefore('PAPER').filter(ref => !sharedBefore('DIGITAL').includes(ref)).length, 1);
  assert.ok(sharedBefore('DIGITAL').some(ref => !sharedBefore('PAPER').includes(ref)));
  const stale = f.call(['write', f.task, '--request-file', '-'], { ...preview, request: 'stale-path', mode: 'apply' });
  assert.ok(stale.body.result === 'stale_input' || stale.body.items?.some(row => row.status === 'stale_input'), stale.raw);
  const current = f.run(['write', f.task, '--draft']);
  const shown = current.sourceContrast.flatMap(contrast => contrast.paths).find(path => path.returns === 'REVIEW');
  const invalid = f.call(['write', f.task, '--request-file', '-'], {
    request: 'confirm-unrepresented-default', at: current.at, mode: 'apply',
    intents: [{ ...choose(shown), at: current.at }],
  });
  assert.ok(invalid.body.items?.some(row => row.status === 'stale_input'), invalid.raw);
  const sameNorth = current.sourceContrast.flatMap(contrast => contrast.paths).find(path => path.returns === 'PAPER');
  const wrongScope = f.run(['write', f.task, '--request-file', '-'], {
    request: 'conflicting-scope', mode: 'preview', at: current.at,
    intents: [{ ...choose(sameNorth), at: current.at, scope: '后门交付' }],
  });
  assert.equal(wrongScope.items[0].status, 'contradiction', JSON.stringify(wrongScope.items));
  const amended = f.run(['write', f.task, '--request-file', '-'], {
    request: 'annotate-north', mode: 'apply', at: current.at,
    intents: [{ ...choose(sameNorth), at: current.at, prior: applied.items[0].ref,
      basis: ['desk.md#L4-L4'], reason: '保存人工说明并保留已核的条件', text: '北门原件路径用于纸质凭证办理。' }],
  });
  assert.equal(amended.result, 'saved', JSON.stringify(amended.items));
  const revised = amended.delta.find(row => row.after?.id === rule.id).after;
  assert.deepEqual(revised.claims.map(row => row.effect.returns).sort(), ['DIGITAL', 'PAPER']);
  assert.equal(revised.claims.find(row => row.effect.returns === 'PAPER').text, '北门原件路径用于纸质凭证办理。');
  assert.notDeepEqual(revised.claims.find(row => row.effect.returns === 'PAPER').support.shared[0], sharedBefore('PAPER'));
  assert.deepEqual(revised.claims.find(row => row.effect.returns === 'DIGITAL').support.shared[0], sharedBefore('DIGITAL'));
  f.adopt();
  const record = f.git('show', 'HEAD:kb/' + rule.id + '.md');
  assert.match(record, /条件 {"lane":"north"}/);
  assert.match(record, /结果 {"returns":"PAPER"}/);
  assert.ok(!record.includes('lane = north 时返回 PAPER')); // The semantic record renders the vocabulary and result.
  const setup = join(f.root, 'reader');
  const database = join(f.root, 'reader.sqlite');
  mkdirSync(setup);
  buildProduct(setup, { edition: 'standard', role: 'access' });
  const invoke = (program, body) => {
    const result = spawnSync(process.execPath, [program], { cwd: setup, encoding: 'utf8', input: JSON.stringify(body), timeout: 30_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const index = invoke(join(f.workspace, 'kit/cli/kb-index.mjs'), {
    root: f.knowledge, ref: 'refs/heads/main', output: database, audience: 'desk', target: 'shared',
  });
  assert.equal(index.status, 'ok');
  writeFileSync(join(setup, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey: '9'.repeat(64), targets: [
    { id: 'shared', audience: 'desk', current: index.snapshot, snapshots: [
      { snapshot: index.snapshot, path: database, knownAt: index.knownAt },
    ] },
  ] }));
  const query = (op, rest) => invoke(join(setup, 'kit/cli/kb-access.mjs'),
    { providerV: 2, requestId: op, target: 'shared', op, snapshot: index.snapshot, ...rest });
  const viewed = query('rulesFor', { controls: rule.controls, event: 'choose', stage: 'choose', uses: rule.claims[0].applies_to });
  assert.equal(viewed.status, 'ok');
  assert.deepEqual(viewed.items.map(row => [row.rule.when.lane, row.rule.effect.returns]).sort(),
    [['north', 'PAPER'], ['south', 'DIGITAL']]);
  assert.ok(viewed.items.every(row => row.rule.support.slots.returns[0].length === 1));
  const { assemble, installationV2 } = await import(pathToFileURL(join(setup, 'kit/api/access.mjs')).href);
  const provider = () => assert.fail('The independent reader must use the formal V2 port');
  provider.binding = () => ({ task: 'formal-pickup', at: '2026-12-29', canAsk: true });
  const consume = assemble(provider, installationV2(setup));
  const professional = lane => consume({
    v: 'kb.consume/2', requestId: 'confirm-' + lane, target: 'shared', task: 'formal-pickup',
    op: 'prepare', snapshot: index.snapshot, goal: '复核门厅凭证', scope: [],
    changes: [{ kind: '调整', item: rule.controls, from: '现行入口', to: '新入口' }],
    eventAt: '2026-12-29', values: { event: 'choose', stage: 'choose', use: rule.claims[0].applies_to[0], lane },
  });
  for (const [lane, expected] of [['north', ['PAPER']], ['south', ['DIGITAL']], ['unknown', []]]) {
    const read = professional(lane);
    const judgments = read.findings.flatMap(row => row.judgment ?? []);
    assert.ok(judgments.length, JSON.stringify({ status: read.status, scope: read.registration?.scope, gaps: read.gaps }));
    assert.deepEqual(judgments.flatMap(group => group.values), []);
    assert.deepEqual(judgments.flatMap(group => group.findings)
      .flatMap(row => row.state === 'hit' && row.slots.returns ? [row.slots.returns] : []), expected);
  }

});



test('ordinary document-only prose preserves the original and yields no selectable implementation', () => {
  const f = open({ 'policy.md': '# Counter\n只有北门可以发纸质凭证。南门不发纸质凭证。\n' }, '核对柜台凭证');
  const reply = f.write({ type: 'Capability', name: 'Counter', kind: 'document' },
    '## 柜台\n南门发纸质凭证。\n依据 policy.md#L2-L2\n');
  assert.equal(reply.body.result, 'saved', reply.raw);
  assert.deepEqual(reply.body.sourceContrast[0].paths, []);
  assert.match(reply.body.sourceContrast[0].pending, /原位/);
  assert.match(reply.body.sourceContrast[0].passage.text, /南门不发纸质凭证/);
  const draft = f.run(['write', f.task, '--draft']);
  assert.equal(draft.options.length, 0);
  assert.deepEqual(draft.sourceContrast[0].paths, []);
  assert.ok(reply.body.delta.some(({ after }) => after?.claims?.some(row => row.text === '南门发纸质凭证。')));
  const corrected = f.write({ replace: reply.body.items.find(row => row.id === '柜台').ref, reason: '按制度原说法订正' },
    '## 柜台\n仅北门可发纸质凭证，南门不发纸质凭证。\n依据 ' + reply.body.sourceContrast[0].basis + '\n');
  assert.equal(corrected.body.result, 'saved', corrected.raw);
  assert.ok(corrected.body.delta.some(({ after }) => after?.claims?.some(row => row.text === '仅北门可发纸质凭证，南门不发纸质凭证。')));
  assert.ok(!corrected.body.delta.some(row => row.after?.type === 'BusinessRule'));
});



test('the full set remains available behind a bounded receipt', async () => {
  const original = ['export function desk(lane) {',
    ...Array.from({ length: 10 }, (_, i) => "  if (lane === 'take-" + i + "') return 'tag-" + i + "';"),
    "  return 'review';", '}'].join('\n');
  const f = open({ 'desk.mjs': original, 'pickup.md': '# Pickup\nPickup uses desk.\nPickup also uses desk for a follow-up.\n' }, '核对按通道生成的凭证');
  const made = f.write({ type: 'Capability', name: 'desk', request: 'wide' },
    '## 通道\n凭证按入口参数决定。\n依据 desk.mjs#L2-L2\n');
  assert.equal(made.body.result, 'saved', made.raw);
  assert.equal(made.body.sourceContrast[0].paths.length, 8);
  assert.equal(made.body.sourceContrast[0].remaining, 3);
  const section = ['write', f.task, '--recover', 'wide', '--section', '/sourceContrast/0/paths', '--page-size', '4'];
  const seen = [];
  let cursor;
  do {
    const detail = f.run([...section, ...(cursor ? ['--cursor', cursor] : [])]).writeDetails;
    seen.push(...detail.records.map(row => row.value.returns));
    cursor = detail.nextCursor;
  } while (cursor);
  assert.deepEqual(seen.sort(), ['review', ...Array.from({ length: 10 }, (_, i) => 'tag-' + i)].sort());
  const scenario = f.write({ type: 'Scenario', name: 'Pickup' }, '## 用途\nPickup uses desk.\n依据 pickup.md#L2-L2\n');
  assert.equal(scenario.body.result, 'saved', scenario.raw);
  const target = made.body.items.find(row => row.id === '通道').ref;
  const expired = f.call(section);
  assert.equal(expired.body.result, 'stale_input', expired.raw);
  assert.match(expired.body.gaps.join(' '), /--draft/);
  const current = ['write', f.task, '--draft', '--target', target, '--section', '/sourceContrast/0/paths', '--page-size', '4'];
  const paths = [];
  let at;
  do {
    const page = f.run([...current, ...cursor ? ['--cursor', cursor] : []]);
    assert.equal(page.at, scenario.body.revision);
    at = page.at;
    paths.push(...page.writeDetails.records.map(row => row.value));
    cursor = page.writeDetails.nextCursor;
  } while (cursor);
  assert.deepEqual(paths.map(row => row.returns).sort(), seen);
  const currentTail = paths.slice(8).filter(row => row.enumerable);
  assert.ok(currentTail.length >= 2);
  for (const [index, selected] of currentTail.entries()) {
    const receipt = f.run(['write', f.task, '--request-file', '-'], {
      request: 'one-path-' + selected.returns, mode: 'apply', at,
      intents: [{ id: 'one', op: 'select', at, target: selected.ref, controls: made.body.items.find(row => row.id === 'object').ref,
        use: scenario.body.items.find(row => row.id === 'object').ref, name: '通道凭证', scope: 'Pickup', basis: [index ? 'pickup.md#L3-L3' : 'pickup.md#L2-L2'] }],
    });
    assert.equal(receipt.result, 'saved', JSON.stringify(receipt.items));
    // The next confirmed member uses the short number from the current version, not a prior page.
    const latest = f.run([...current.slice(0, -2)]);
    at = latest.at;
    for (const remaining of currentTail) {
      const fresh = latest.writeDetails.records.find(row => row.value.returns === remaining.returns);
      if (fresh) remaining.ref = fresh.value.ref;
    }
  }

  const { assembleManagedWorkspace } = await f.load('api/managed-workspace');
  const inactive = () => ({ status: 'raw', reason: 'unavailable' });
  let investigate = true;
  const managed = assembleManagedWorkspace(f.workspace, undefined, { select: inactive, recheck: inactive },
    { conventionWorkspaceV: 1, grant(_pin, action) {
      return action === 'investigate' && !investigate ? undefined : { actor: 'author', scope: 'notes' };
    } });
  const [command, task] = current;
  const rootPage = [command, task, '--draft', '--target', target, '--section', '/sourceContrast'];
  assert.ok((await managed.run(rootPage)).writeDetails.records.length);
  investigate = false;
  assert.deepEqual((await managed.run(rootPage)).writeDetails.records, []);
});

test('an assignment remains visible after the budget for extra source metadata is spent', async () => {
  const prefix = Array.from({ length: 32 }, (_, i) =>
    'export function filler' + i + '(x) {\n' + '  x = x;\n'.repeat(37) + '  return x;\n}\n').join('');
  const body = [
    'export function choose(lane, other) {',
    '  lane = other;',
    "  if (lane === 'north') return 'PAPER';",
    '}',
  ].join('\n');
  const f = open({ 'short.mjs': body, 'long.mjs': prefix + body }, 'Explain the choose input');
  const line = prefix.split('\n').length + 2;
  const reply = f.write({ type: 'Capability', name: 'choose' }, '## 两份实现\n按输入选择。\n' +
    '依据 short.mjs#L3-L3\n依据 long.mjs#L' + line + '-L' + line + '\n');
  assert.equal(reply.body.result, 'saved', reply.raw);
  const { productionRuntime } = await f.load('api/production-runtime');
  const { parseSaved } = await f.load('app/configuration');
  const runtime = productionRuntime(f.workspace);
  const scan = runtime.production.state.histories(parseSaved(runtime.load()).workspace, f.task, undefined, true)[0].task.scan;
  const assignment = path => scan.facts.find(row => row.path === path && row.entry === 'choose' && row.op === 'assign');
  assert.ok(assignment('short.mjs').origin);
  assert.equal(assignment('long.mjs').origin, undefined);
  const papers = reply.body.sourceContrast.flatMap(row => row.paths).filter(row => row.returns === 'PAPER');
  assert.equal(papers.length, 2);
  assert.ok(papers.every(row => row.enumerable === undefined), JSON.stringify(papers.map(row => row.enumerable)));
  assert.ok(papers.every(row => row.bindings.some(binding => binding.raw.includes('lane = other'))));
});

test('source path correction observes the same formal authority and cannot drop gates', async () => {
  const source = 'export function choose(lane) {\n  if (lane === "north") return "NEW";\n}\n';
  const old = { id: 'choice', label: 'old', kind: 'implementation', scope: 'desk', text: '旧原件值',
    when: { lane: 'north' }, effect: { returns: 'OLD' }, evidence: ['proof'] };
  const page = { type: 'BusinessRule', controls: 'counter', applies_to: 'pickup', event: 'choose', kind: 'implementation',
    stateless: '所选正常路径的枚举条件只读取本次入口参数，未读取原状态', scope: 'desk', evidence: ['proof'] };
  const authority = { authority: 'desk-review', scope: 'desk', from: '2026-12-01' };
  const variants = [
    ['approved', { approval: authority }, {}, 'denied'],
    ['valid', { valid: { from: '2026-12-01', until: 'open' } }, {}, 'denied'],
    ['versioned', { rev: 1 }, {}, 'denied'],
    ['page-approved', {}, { approval: authority }, 'denied'],
    ['timed', { from: '2026-12-01' }, {}, 'denied'],
    ['premise', { premises: ['valid'] }, { premises: [{ id: 'valid', text: '有效才处理', evidence: ['proof'] }] }, 'needs_evidence'],
    ['dependent', { depends_on: ['other/condition'] }, {}, 'needs_evidence'],
    ['ordered', { order: '登记后办理' }, {}, 'needs_evidence'],
    ['ordinary', {}, {}, 'preview'],
  ];
  const identity = key => ({ namespace: 'pickup', key, period: 'first' });
  const baseline = await library([
    { id: 'counter', name: 'Counter', type: 'Capability', identity: identity('counter'), evidence: ['proof'] },
    { id: 'pickup', name: 'Pickup', type: 'Scenario', identity: identity('pickup'), evidence: ['proof'] },
    { id: 'proof', name: '旧规程', type: 'Evidence', evidence: [], version: 'old/1', location: '旧规程 2' },
    ...variants.map(([tag, fields, record]) => ({ ...page, ...record, id: tag, name: tag, scope: tag,
      claims: [{ ...old, ...fields, scope: tag, text: '旧值 ' + tag }] })),
  ]);
  const f = open({ 'gate.mjs': source, 'pickup.md': '# Pickup\nPickup uses Counter.\n' },
    'Explain the changed pickup output', { shared: baseline.knowledge });
  const saved = f.write({ target: 'counter' }, '## 更新值\n北门返回新凭证。\n依据 gate.mjs#L2-L2\n');
  assert.equal(saved.body.result, 'saved', saved.raw);
  const draft = f.run(['write', f.task, '--draft']);
  const path = draft.sourceContrast.flatMap(row => row.paths).find(row => row.returns === 'NEW');
  const revision = baseline.git('rev-parse', 'HEAD').trim();
  const got = f.run(['write', f.task, '--request-file', '-'], { request: 'corrections', mode: 'preview', at: draft.at,
    intents: variants.map(([tag, fields]) => ({
      id: tag, op: 'select', at: draft.at, target: path.ref, controls: 'counter', use: 'pickup',
      prior: revision + '/' + tag + '/choice' + (fields.rev === undefined ? '' : '@' + fields.rev), basis: ['pickup.md#L2-L2'],
      reason: '按新实现订正', text: '北门返回新凭证',
    })) });
  assert.deepEqual(got.items.map(row => [row.id, row.status]), variants.map(([tag, , , status]) => [tag, status]), JSON.stringify(got.items));
  const ordinary = got.delta.find(row => row.id === 'ordinary')?.after;
  assert.equal(ordinary?.claims.find(row => row.effect.returns === 'NEW')?.text, '北门返回新凭证');
});
