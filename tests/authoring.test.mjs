import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-authoring-'));
after(() => rmSync(root, { force: true, recursive: true }));
const workspace = join(root, 'workspace');
const source = join(root, 'office');
mkdirSync(source);
copyFileSync(new URL('../examples/office/inputs/handbook.md', import.meta.url), join(source, 'handbook.md'));
for (const file of ['hold.mjs', 'maintenance.md', 'transitions.txt', 'ownership.md', 'typed-conditions.jsonl']) {
  copyFileSync(new URL('./fixtures/authoring/' + file, import.meta.url), join(source, file));
}
const guide = readFileSync(new URL('../skills/workspace/authoring.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const guideForm = guide.split("@'\n").slice(1).map(part => part.split("\n'@")[0]).find(part => part.includes('\naxis:'));
writeFileSync(join(source, 'loan.md'), guide.split('```text\n')[1].split('```')[0]);
buildWorkspace(workspace);
const kit = file => import(pathToFileURL(join(workspace, 'kit', file)));
const { assemble } = await kit('api/workspace.mjs');
const { assembleManagedWorkspace } = await kit('api/managed-workspace.mjs');
const { productionRuntime } = await kit('api/production-runtime.mjs');
const { compileWrite, openWriteDraft, parseWriteForm, writeReferences } = await kit('app/production/authoring.mjs');
const { review } = await kit('app/production/review.mjs');
const { mergeProductionCandidates } = await kit('app/production/coverage.mjs');
const { selectPreparation } = await kit('app/production/coverage-delivery.mjs');
const { revisions } = await kit('knowledge/revisions.mjs');
const { advance, validate } = await kit('app/production/item.mjs');
const { evidence } = await kit('knowledge/reconstruction/evidence.mjs');
const { axes, conditions, exitEvidenceGap, literal, outcome } = await kit('app/production/authoring-observations.mjs');
const { evaluate } = await kit('knowledge/judgment/conditions.mjs');

const call = assemble(workspace, { version: 'office-authoring-test' });
assert.equal(call(['init', '--config-file', '-', '--apply'], JSON.stringify({
  format: 1, sources: [{ id: 'office', kind: 'directory', root: source }],
})).result, 'applied');
const task = call(['build', '--source', 'office', '--goal-file', '-'], '核对设备领取的交付记录');
const originalWork = task.items.find(item => item.rows.includes(task.inventory.find(row => row.line === 5 && row.kind === 'exit')?.id));
const item = originalWork?.item ?? task.items[0].item;
const readRange = (path, lines, work = item) => call(['read', task.task, '--item', work, '--source', 'office', '--path', path,
  '--lines', lines]);
const read = line => readRange('handbook.md', line + '-' + line);
const first = read(3);
const second = read(5);
const lifecycle = readRange('maintenance.md', '3-3');
const capacity = readRange('maintenance.md', '5-5');
const singleSentence = readRange('maintenance.md', '7-7');
const resultOnly = readRange('maintenance.md', '9-9');
const ambiguousState = readRange('maintenance.md', '11-11');
const transitions = readRange('transitions.txt', '1-4');
const typedProofs = [1, 2, 3].map(line => readRange('typed-conditions.jsonl', line + '-' + line).evidence);
const guideWays = readRange('loan.md', '2-2');
const guideProof = readRange('loan.md', '3-3');
assert.equal(first.result, 'ok');
assert.equal(second.result, 'ok');
const runtime = productionRuntime(workspace);
const histories = runtime.production.state.histories(task.workspace, task.task, undefined, true);
const context = {
  histories, baseline: [], revision: 'r0', item,
  identity: { strategy: 'anchored-local/1', namespace: 'office-test', period: 'initial' },
  evidenceText(history, reference) {
    const fixed = history.task.sources.find(source => source.id === reference.source);
    const result = runtime.production.sources.read(history.task.task, fixed, reference.path, reference.lines);
    assert.equal(result.observation.id, reference.id);
    return result.content;
  },
};
const design = readFileSync(new URL('../docs/v32/authoring.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const example = design.split("@'\n")[1].split("\n'@")[0];
const firstWrite = parseWriteForm(example.replaceAll('basis: e1', 'basis: ' + first.evidence)
  .replaceAll('basis: e2', 'basis: ' + second.evidence));

function next(context, groups, revision) {
  const pending = groups.flatMap(group => group.submissions);
  return { ...context, revision, histories: context.histories.map(history => ({ ...history,
    submissions: [...history.submissions, ...pending.filter(row => row.item === history.task.item)
      .map(({ raw, proposal, dependencies }) => ({ raw, revision: proposal.revision + 1, dependencies }))],
  })) };
}

function successful(context, request) {
  const groups = compileWrite(context, request);
  assert.ok(groups.length);
  assert.ok(groups.every(group => group.items.every(item => ['preview', 'unchanged'].includes(item.status))), JSON.stringify(groups));
  return groups;
}

function rulePage(context) {
  const changes = mergeProductionCandidates(context.histories, context.baseline);
  return [...changes.added, ...changes.modified].find(row => row.after.type === 'BusinessRule').after;
}

const findRef = (groups, id) => groups.flatMap(group => group.items).find(row => row.id === id)?.ref;

test('the public form supplies its own independent denominator and carries the stage and actual result into K', () => {
  const [group] = successful(context, firstWrite);
  assert.ok(group.gaps.some(gap => gap.includes('方式 = 窗口')));
  const after = next(context, [group], 'r1');
  const page = rulePage(after);
  assert.equal(page.claims.length, 1);
  assert.equal(page.claims[0].stage, '交付');
  assert.deepEqual(page.claims[0].effect, { 交付记录: '电子' });
  const window = group.items.find(row => row.id === 'x1').ref;
  const object = group.items.find(row => row.id === 'o').ref;
  const use = group.items.find(row => row.id === 'u').ref;
  const rule = firstWrite.intents.find(row => row.op === 'rule');
  const form = { request: 'complete', at: 'r1', mode: 'apply', intents: [{ ...rule, target: object, use, exit: window,
    when: ['方式 = 窗口'], effect: ['纸质签收适用范围 = 仅窗口'] }] };
  const filled = successful(after, form);
  const complete = next(after, filled, 'r2');
  assert.equal(rulePage(complete).claims.length, 2);
  const verified = review(complete.histories, [], true);
  assert.ok(!verified.checks.grid.holes.some(hole => hole.event === '发放设备'));
  const unregistered = structuredClone(firstWrite);
  delete unregistered.intents.at(-1).stageBasis;
  const notStaged = next(context, successful(context, unregistered), 'r1');
  assert.equal(rulePage(notStaged).claims[0].stage, undefined);
  const noInventory = structuredClone(firstWrite);
  noInventory.intents = noInventory.intents.filter(row => row.op !== 'inventory');
  noInventory.intents.at(-1).exit = second.evidence;
  const [blocked] = compileWrite(context, noInventory);
  assert.equal(blocked.items.at(-1).status, 'needs_evidence');
  assert.equal(blocked.submissions.length, 0);
});

test('the packaged cold-start guide can be copied from independent source to a preview with one missing cell', () => {
  const form = guideForm.replaceAll('<修订>', context.revision)
    .replaceAll('<依据1>', guideWays.evidence).replaceAll('<依据2>', guideProof.evidence);
  const result = successful(context, parseWriteForm(form));
  const page = rulePage(next(context, result, 'r1'));
  assert.deepEqual(page.claims[0].effect, { 凭证: '电子' });
  assert.equal(page.claims[0].stage, '借出登记');
  assert.ok(result[0].gaps.some(gap => gap.includes('方式 = 窗口')));
});

test('short-form thresholds are unsupported across inventory, rule conditions and effects', () => {
  const input = example.replaceAll('basis: e1', 'basis: ' + first.evidence).replaceAll('basis: e2', 'basis: ' + second.evidence);
  const fromGuide = guideForm.replaceAll('<修订>', context.revision)
    .replaceAll('<依据1>', guideWays.evidence).replaceAll('<依据2>', guideProof.evidence);
  for (const [form, source, changed, id] of [
    [fromGuide, 'axis: 方式 = 窗口, 借用柜', 'axis: 方式 <= 借用柜', 'action'],
    [fromGuide, 'axis: 方式 = 窗口, 借用柜', 'axis: 方式 &lt;= 借用柜', 'action'],
    [input, 'when: 方式 = 自助柜', 'when: 方式 >= 自助柜', 'x2'],
    [input, 'when: 方式 = 自助柜', 'when: 数量 >= 10', 'x2'],
    [input, 'effect: 交付记录 = 电子', 'effect: 交付记录 <= 电子', 'x2'],
    [input, 'effect: 交付记录 = 电子', 'effect: 交付记录 ≥ 电子', 'x2'],
  ]) {
    assert.ok(form.includes(source));
    const [group] = compileWrite(context, parseWriteForm(form.replace(source, changed)));
    const result = group.items.find(item => item.id === id);
    assert.equal(result.status, 'unsupported', JSON.stringify(group.items));
    assert.match(result.reason, /note.*原话.*独立原位.*枚举/);
    assert.equal(group.submissions.length, 0);
  }
  const supported = parseWriteForm(input.replaceAll('when: 方式 = 自助柜', 'when: 方式 != 窗口'));
  const saved = next(context, successful(context, supported), 'r1');
  assert.deepEqual(rulePage(saved).claims[0].when, { 方式: '自助柜' });
  const { writeRevision } = call(['review', task.task, '--summary']);
  const preview = call(['write', task.task, '--request-file', '-'], fromGuide.replace('at: r0', 'at: ' + writeRevision)
    .replace('axis: 方式 = 窗口, 借用柜', 'axis: 方式 <= 借用柜'));
  assert.equal(preview.result, 'preview');
  assert.equal(preview.items.find(item => item.id === 'action').status, 'unsupported');
  const text = '20 <= 限额 >= 5';
  assert.equal(outcome(['显示值 = ' + text]).显示值, text);
  assert.equal(outcome(['显示值 = <= 10']).显示值, '<= 10');
});

test('authoring feedback points back to exact cited values and keeps different exits separate', () => {
  const input = example.replaceAll('basis: e1', 'basis: ' + first.evidence).replaceAll('basis: e2', 'basis: ' + second.evidence);
  const initial = 'axis: 方式 = 窗口, 自助柜\nbasis: ' + first.evidence;
  function issue(form, id) {
    const [group] = compileWrite(context, parseWriteForm(form));
    assert.equal(group.submissions.length, 0);
    return group.items.find(item => item.id === id);
  }
  const joined = issue(input.replace(initial, initial + ', ' + second.evidence), 'a');
  assert.match(joined.reason, /basis.*每行只填一个.*重复原字段/);
  const joinedStage = issue(input.replace('stage-basis: ' + second.evidence,
    'stage-basis: ' + second.evidence + ', ' + first.evidence), 'r');
  assert.match(joinedStage.reason, /stage-basis.*每行只填一个/);

  const axis = issue(input.replace(initial, 'axis: 方式 = 窗口, 远程柜\naxis: 班次 = 守夜班\nbasis: ' + first.evidence), 'a');
  assert.equal(axis.status, 'needs_evidence');
  assert.match(axis.reason, /方式.*远程柜.*班次.*守夜班/);
  assert.doesNotMatch(axis.reason, /“窗口”/);
  assert.match(axis.reason, /office\/handbook\.md:3-3/);
  assert.deepEqual(axis.basis, [first.evidence]);

  const result = issue(input.replace('effect: 交付记录 = 电子', 'effect: 交付记录 = 完毕'), 'x2');
  assert.match(result.reason, /未识别.*交付记录 = 完毕.*claim/);
  assert.match(result.reason, /office\/handbook\.md:5-5/);
  const split = issue(input.replace('effect: 交付记录 = 电子', 'effect: 纸质签收适用范围 = 仅窗口'), 'x2');
  assert.equal(split.status, 'needs_evidence');
  assert.match(split.reason, /分别可见.*同一出口.*方式 = 自助柜.*纸质签收适用范围 = 仅窗口/);
  assert.deepEqual(split.basis, [second.evidence]);
});

test('exit feedback identifies an unrecognized result field or an unregistered prose result state', () => {
  const source = ['借用柜生成电子凭证。'];
  const when = { 方式: '借用柜' };
  const axes = { 方式: { named: ['柜台', '借用柜'] } };
  assert.match(exitEvidenceGap(source, when, { 类型: '电子' }, axes), /结果字段“类型”.*沿用.*结果名称/);
  assert.equal(exitEvidenceGap(source, when, { 凭证: '电子' }, axes), undefined);

  const prose = ['由待处理变为已完成。'];
  const effect = { state: '已完成' };
  assert.match(exitEvidenceGap(prose, {}, effect, {}, ['待处理'], ['待处理']), /结果状态“已完成”.*未登记.*补登/);
  assert.equal(exitEvidenceGap(prose, {}, effect, {}, ['待处理'], ['待处理', '已完成']), undefined);
  const structured = ['{"initialState":"待处理","afterState":"已完成"}'];
  assert.equal(exitEvidenceGap(structured, {}, effect, {}, ['待处理'], ['待处理']), undefined);
});

test('exact edits work with rules and without rules, preserving the sibling and the old revision', () => {
  for (const withRule of [true, false]) {
    const request = { ...firstWrite, intents: withRule ? firstWrite.intents : firstWrite.intents.filter(row => row.op !== 'inventory' && row.op !== 'rule') };
    const saved = successful(context, request);
    const after = next(context, saved, 'r1');
    const ref = id => saved[0].items.find(row => row.id === id).ref;
    const intents = [{ id: 'name', op: 'rename', target: ref('o'), name: '设备发放与交付', basis: [second.evidence] },
      { id: 'correct', op: 'replace', target: ref('c'), text: '自助柜生成电子交付记录。', basis: [second.evidence] }];
    const edited = successful(after, { request: 'edit', at: 'r1', mode: 'apply', intents });
    assert.equal(edited[1].submissions[0].proposal.revision, edited[0].submissions[0].proposal.revision + 1);
    const final = next(after, edited, 'r2');
    const changes = mergeProductionCandidates(final.histories, []);
    const record = changes.added.find(row => row.after.name === '设备发放与交付').after;
    assert.deepEqual(record.claims.map(row => row.text), ['自助柜生成电子交付记录。']);
    assert.ok(record.aliases.includes('设备交付'));
    assert.ok(changes.added.some(row => row.after.links?.some(edge => edge.rel === 'uses')));
    const history = final.histories.find(history => history.task.item === item);
    assert.ok(revisions(history.submissions).result.get(1).claims.some(claim => claim.text === '自助柜记录交付。'));

    const registered = { ...context, revision: 'k1', baseline: changes.added.map(({ path, after: record }) => ({ path, record })) };
    const published = writeReferences(registered).find(row => row.kind === 'claim' && row.name === '自助柜生成电子交付记录。');
    const correction = successful(registered, { request: 'k-edit', at: 'k1', mode: 'apply', intents: [
      { id: 'withdraw', op: 'withdraw', target: published.ref, reason: '撤回旧表述', basis: [second.evidence] },
    ] });
    const corrected = next(registered, correction, 'k2');
    assert.deepEqual(mergeProductionCandidates(corrected.histories, registered.baseline).modified
      .find(change => change.id === record.id).after.claims, []);
  }
});

test('a frozen draft checks the full set and keeps independent editing when a common effect is false', () => {
  const first = successful(context, firstWrite);
  const after = next(context, first, 'r1');
  const draft = openWriteDraft(after, { event: '发放设备' });
  const option = draft.options[0];
  assert.equal(option.denominator, 2);
  assert.equal(option.variants.length, 2);
  assert.deepEqual(option.counterexample.when, { 方式: '窗口' });
  const select = { id: 'all', op: 'select', target: option.ref, at: draft.at };
  const name = { id: 'name', op: 'rename', target: first[0].items.find(row => row.id === 'o').ref,
    name: '设备交付点', basis: [second.evidence] };
  const request = { request: 'select-office', at: 'r1', mode: 'apply', intents: [select, name] };
  const full = compileWrite(after, request);
  assert.equal(full[0].submissions.length, 0);
  assert.equal(full[0].items[0].status, 'contradiction');
  assert.equal(full[1].submissions.length, 1);
  const subset = successful(after, { ...request, intents: [{ ...select, where: ['方式 = 自助柜'] }, name] });
  assert.equal(subset[0].items[0].status, 'unchanged');
  assert.match(subset[0].items[0].after, /1\/2/);
  const changed = next(after, subset, 'r2');
  assert.equal(compileWrite(changed, { ...request, at: 'r2', intents: [select] })[0].items[0].status, 'stale_input');
});

test('a new task can open an evidence-based draft before authoring any rule', () => {
  const raw = openWriteDraft(context);
  assert.ok(raw.observations.some(row => row.original?.includes('自助柜生成电子交付记录') && row.pending));
  const seeded = successful(context, { ...firstWrite, intents: firstWrite.intents.filter(row => row.op !== 'rule') });
  const after = next(context, seeded, 'r1');
  const draft = openWriteDraft(after, { event: '发放设备' });
  const option = draft.options.find(option => option.predicate['交付记录'] === '电子');
  assert.equal(option.denominator, 2);
  assert.equal(option.use, undefined);
  const ref = id => seeded[0].items.find(row => row.id === id).ref;
  const compiled = successful(after, { request: 'first-draft', at: 'r1', mode: 'apply', intents: [{ id: 'choose',
    op: 'select', target: option.ref, at: draft.at, use: ref('u'), name: '交付记录方式', where: ['方式 = 自助柜'],
    stage: '交付', stageBasis: [second.evidence],
  }] });
  const checked = rulePage(next(after, compiled, 'r2'));
  assert.deepEqual(checked.claims[0].effect, { 交付记录: '电子' });
  assert.equal(checked.claims[0].stage, '交付');
});

test('different frozen choices save in either order, and a preceding withdrawal expires that exact choice', () => {
  const first = successful(context, { ...firstWrite, intents: firstWrite.intents.filter(row => row.op !== 'rule') });
  const after = next(context, first, 'r1');
  const draft = openWriteDraft(after, { event: '发放设备' });
  const choices = draft.options.map(option => ({ id: option.ref, op: 'select', target: option.ref, at: draft.at,
    name: '设备交付记录', use: findRef(first, 'u'),
    where: [option.predicate['交付记录'] ? '方式 = 自助柜' : '方式 = 窗口'],
  }));
  assert.equal(choices.length, 2);
  for (const intents of [choices, [...choices].reverse()]) {
    const saved = successful(after, { request: 'paired-choices', at: 'r1', mode: 'apply', intents });
    assert.ok(saved.every(group => group.submissions.length === 1));
    assert.equal(rulePage(next(after, saved, 'r2')).claims.length, 2);
    const firstChoice = next(after, [saved[0]], 'r2');
    const otherEffect = draft.options.find(option => option.ref === intents[1].target).predicate;
    assert.ok(openWriteDraft(firstChoice).options.some(row => JSON.stringify(row.predicate) === JSON.stringify(otherEffect)));
  }
  const removed = compileWrite(after, { request: 'withdraw-before-selection', at: 'r1', mode: 'apply', intents: [
    { id: 'remove', op: 'withdraw', target: findRef(first, 'x1'), reason: '该出口待核', basis: [second.evidence] }, choices[1],
  ] });
  assert.equal(removed[0].submissions.length, 1);
  assert.equal(removed[1].items[0].status, 'stale_input');
});

test('reselecting two differently worded branches keeps both originals', () => {
  const cabinet = firstWrite.intents.find(row => row.op === 'rule');
  const first = successful(context, { ...firstWrite, intents: [...firstWrite.intents.map(row => row === cabinet ?
    { ...row, text: '自助柜的凭证是电子记录。' } : row), { ...cabinet, id: 'paper', text: '窗口所发的为纸质签收条。',
    exit: '@x1', when: ['方式 = 窗口'], effect: ['纸质签收适用范围 = 仅窗口'],
  }] });
  const after = next(context, first, 'r1');
  const draft = openWriteDraft(after);
  const paper = draft.options.find(option => option.predicate['纸质签收适用范围']);
  const current = successful(after, { request: 'reselect-paper', at: 'r1', mode: 'apply', intents: [
    { id: 'confirm', op: 'select', target: paper.ref, at: 'r1', where: ['方式 = 窗口'] },
  ] });
  assert.equal(current[0].items[0].status, 'unchanged');
  assert.equal(current[0].submissions.length, 0);
  assert.deepEqual(new Set(rulePage(after).claims.map(row => row.text)),
    new Set(['自助柜的凭证是电子记录。', '窗口所发的为纸质签收条。']));
});

test('an exact K rule correction with fresh stage evidence supersedes the old branch', () => {
  const unregistered = structuredClone(firstWrite);
  delete unregistered.intents.at(-1).stage;
  delete unregistered.intents.at(-1).stageBasis;
  const first = successful(context, unregistered);
  const before = mergeProductionCandidates(next(context, first, 'r1').histories, []);
  const baseline = before.added.map(({ path, after: record }) => ({ path, record }));
  const established = { ...context, baseline, revision: 'k0' };
  const registered = writeReferences(established).find(row => row.kind === 'rule' && !row.item);
  const object = writeReferences(established).find(row => row.kind === 'object' && row.name === '设备交付');
  const request = { request: 'stage-correction', at: 'k0', mode: 'apply', intents: [
    ...firstWrite.intents.filter(row => row.op === 'inventory').map(row => ({ ...row, target: object.ref })),
    { id: 'fix', op: 'replace', group: 'issue', target: registered.ref, exit: '@x2', basis: [second.evidence],
      stage: '交付', stageBasis: [second.evidence], effect: ['交付记录 = 电子'] },
  ] };
  const compiled = successful(established, request);
  const corrected = rulePage(next(established, compiled, 'k1'));
  assert.equal(corrected.claims.length, 1);
  assert.equal(corrected.claims[0].stage, '交付');
  assert.notEqual(corrected.claims[0].id, baseline.find(row => row.record.id === corrected.id).record.claims[0].id);
});

test('the typed condition domain distinguishes native JSON from identically spelled text', () => {
  const lines = readFileSync(join(source, 'typed-conditions.jsonl'), 'utf8').trim().split(/\r?\n/);
  assert.throws(() => axes({ axis: ['许可 = true, false'] }, lines), { status: 'ambiguous' });
  const mixed = axes({ axis: ['许可 = json:true, json:"true", false', '件数 = 1', '托位 = 01'] }, lines);
  assert.deepEqual(mixed.许可.named, [true, 'true', false]);
  assert.deepEqual(mixed.件数.named, [1]);
  assert.deepEqual(mixed.托位.named, ['01']);
  assert.throws(() => conditions(['许可 = true'], mixed), { status: 'ambiguous' });
  assert.deepEqual(conditions(['许可 != json:true'], mixed).许可, [false, 'true']);
  assert.deepEqual(axes({ axis: ['许可 = true, false'] }, ['许可值文字为 true 或 false。']).许可.named, ['true', 'false']);
  assert.equal(exitEvidenceGap(lines, { 许可: true }, { returns: 'OPEN' }, mixed), undefined);
  assert.equal(exitEvidenceGap(lines, { 许可: 'true' }, { returns: 'LABEL' }, mixed), undefined);
  assert.match(exitEvidenceGap(lines, { 许可: 'true' }, { returns: 'OPEN' }, mixed), /条件类型.*json:true/);
  assert.ok(exitEvidenceGap(['许可 true 时返回 OPEN。'], { 许可: true }, { returns: 'OPEN' }, mixed));
});

test('other and unknown cannot repeat the spelling of a named native value', () => {
  const axis = ['许可 = true'];
  const evidence = ['{"许可":true}'];
  for (const key of ['other', 'unknown']) {
    assert.throws(() => axes({ axis, [key]: ['许可 = true'] }, evidence), { status: 'ambiguous' });
  }
  assert.deepEqual(axes({ axis, other: ['许可 = OTHER'], unknown: ['许可 = 远端未核'] },
    [...evidence, '否则输出 OTHER。']).许可, { named: [true], rest: 'OTHER', unseen: ['远端未核'] });
});

test('typed authoring keeps boolean holes and supports exact correction of old K text predicates', () => {
  const group = 'typed';
  const event = '许可核验';
  const scope = '本次许可';
  const stage = '核验';
  const act = (id, op, fields) => ({ id, op, item, group, ...fields });
  const ready = firstWrite.intents.filter(row => ['o', 'u'].includes(row.id)).map(row => ({ ...row, group, item }));
  const clearance = [
    act('action', 'inventory', { entry: 'action', target: '@o', event, scope, axis: ['许可 = true, false'], basis: typedProofs.slice(0, 2) }),
    act('state', 'inventory', { entry: 'state', target: '@o', event, scope, state: 'stateless',
      reason: '记录只以许可决定结果', basis: [typedProofs[0]] }),
    ...[0, 1].map(index => act('exit-' + index, 'inventory', { entry: 'exit', target: '@o', event, scope,
      when: [index ? '许可 != true' : '许可 = true'], effect: [index ? '返回 = HOLD' : '返回 = OPEN'], basis: [typedProofs[index]] })),
  ];
  const rules = [0, 1].map(index => act('rule-' + index, 'rule', { target: '@o', use: '@u', name: '许可核验规则',
    event, kind: 'implementation', scope, state: 'stateless', exit: '@exit-' + index,
    when: [index ? '许可 != true' : '许可 = true'], effect: [index ? '返回 = HOLD' : '返回 = OPEN'], basis: [typedProofs[index]],
    stage, stageBasis: [typedProofs[index]] }));
  const request = { request: 'typed-domain', at: 'r0', mode: 'apply' };
  const partial = successful(context, { ...request, intents: [...ready, ...clearance, rules[0]] });
  const report = review(next(context, partial, 'partial').histories, [], true);
  assert.ok(report.checks.grid.holes.some(row => row.event === event && row.when.许可 === false));
  assert.ok(!report.checks.grid.holes.some(row => row.event === event && row.when.许可 === 'false'));

  const complete = successful(context, { ...request, intents: [...ready, ...clearance, ...rules] });
  const typed = mergeProductionCandidates(next(context, complete, 'complete').histories, []);
  const baseline = typed.added.map(({ path, after }) => {
    const record = structuredClone(after);
    if (record.type === 'BusinessRule') {
      record.conditions.许可.named = record.conditions.许可.named.map(String);
      for (const clause of record.claims) {
        clause.id = 'old-' + clause.when.许可;
        clause.text = '旧许可值 ' + clause.when.许可;
        clause.when.许可 = String(clause.when.许可);
      }
    }
    return { path, record };
  });
  const registered = { ...context, baseline, revision: 'old-k' };
  const refs = writeReferences(registered);
  const owner = refs.find(row => row.kind === 'object' && row.name === '设备交付').ref;
  const old = baseline.find(row => row.record.type === 'BusinessRule').record;
  const corrected = successful(registered, { ...request, at: registered.revision, intents: [
    ...clearance.map(intent => ({ ...intent, target: owner })),
    ...rules.map((rule, index) => act('fix-' + index, 'replace', {
      target: refs.find(row => row.kind === 'rule' && row.name === old.claims.find(clause => clause.when.许可 === String(!index)).text).ref,
      exit: rule.exit, when: rule.when, effect: rule.effect, basis: rule.basis, stage, stageBasis: rule.stageBasis,
    })),
  ] });
  const current = rulePage(next(registered, corrected, 'new-k'));
  assert.deepEqual(new Set(current.conditions.许可.named), new Set([false, true]));
  assert.deepEqual(new Set(current.claims.map(row => row.when.许可)), new Set([false, true]));
  for (const clause of current.claims) {
    assert.equal(evaluate(clause.when, { 许可: clause.when.许可 }).state, 'yes');
    assert.equal(evaluate(clause.when, { 许可: String(clause.when.许可) }).state, 'no');
    assert.equal(evaluate(clause.when, {}).state, 'unknown');
  }
});

test('local and contradictory intents cannot fabricate stable identity or other effects', () => {
  const bad = structuredClone(firstWrite);
  bad.intents.find(row => row.id === 'x2').effect = ['交付记录 = 纸质'];
  assert.equal(compileWrite(context, bad)[0].items.find(row => row.id === 'x2').status, 'needs_evidence');
  const extra = { id: 'scratch', op: 'note', text: '保留其他入口的原话。' };
  const independent = compileWrite(context, { ...bad, intents: [...bad.intents, extra] });
  assert.equal(independent[0].submissions.length, 0);
  assert.equal(independent[1].submissions.length, 1);
  const local = { ...context, identity: undefined };
  const saved = successful(local, firstWrite);
  const after = next(local, saved, 'r1');
  assert.ok(writeReferences(after).some(row => row.kind === 'object' && row.name === '设备交付'));
  assert.ok(!mergeProductionCandidates(after.histories, []).added.some(row => row.after.type === 'Capability'));
});

test('a corrected inventory row can reuse its exact position without deleting the replacement', () => {
  const seed = { ...firstWrite, intents: firstWrite.intents.filter(row => ['o', 'a'].includes(row.id)) };
  const action = seed.intents.find(row => row.id === 'a');
  const first = successful(context, { ...seed, intents: seed.intents.map(row => row === action ?
    { ...row, axis: ['方式 = 自助柜'] } : row) });
  const after = next(context, first, 'r1');
  const repaired = successful(after, { request: 'inventory-correction', at: 'r1', mode: 'apply', intents: [
    { id: 'old-action', op: 'withdraw', group: 'repair', target: findRef(first, 'a'), reason: '补齐漏列取值', basis: [second.evidence] },
    { ...action, group: 'repair', target: findRef(first, 'o') },
  ] });
  const current = revisions(next(after, repaired, 'r2').histories.find(history => history.task.item === item).submissions);
  assert.deepEqual(current.result.get(1).inventory[0].conditions.方式.named, ['自助柜']);
  assert.deepEqual(current.current.inventory[0].conditions.方式.named, ['窗口', '自助柜']);
});

test('correcting the source of a clearance row cannot bring back a withdrawn action or state', () => {
  const owner = firstWrite.intents.find(row => row.id === 'o');
  const action = firstWrite.intents.find(row => row.id === 'a');
  const original = successful(context, { request: 'mistaken-action', at: 'r0', mode: 'apply', intents: [owner,
    { ...action, axis: ['方式 = 自助柜'], basis: [second.evidence] },
  ] });
  const after = next(context, original, 'r1');
  const corrected = successful(after, { request: 'correct-source', at: 'r1', mode: 'apply', intents: [
    { id: 'retire', op: 'withdraw', group: 'corrected', target: findRef(original, 'a'), reason: '回到动作定义的原位', basis: [first.evidence] },
    { ...action, id: 'correct', group: 'corrected', target: findRef(original, 'o') },
    { ...firstWrite.intents.find(row => row.id === 'x2'), group: 'corrected', target: findRef(original, 'o') },
  ] });
  const rows = revisions(next(after, corrected, 'r2').histories.find(history => history.task.item === item).submissions).current.inventory;
  assert.deepEqual(rows.filter(row => row.kind === 'event').map(row => row.evidence), [[first.evidence]]);
  assert.equal(rows.filter(row => row.kind === 'exit').length, 1);

  const define = (id, fields) => ({ id, op: 'inventory', group: 'intake', target: '@o', event: '入库', scope: '入库验收', ...fields });
  const oldState = successful(context, { request: 'mistaken-state', at: 'r0', mode: 'apply', intents: [
    { ...owner, group: 'intake' }, define('mistaken', { entry: 'state', state: 'stateless', reason: '整理时误判原状态无关', basis: [second.evidence] }),
    define('act', { entry: 'action', basis: [lifecycle.evidence] }),
  ] });
  const beforeState = next(context, oldState, 'r1');
  const target = findRef(oldState, 'o');
  const transition = define('transition', { target, entry: 'exit', state: '待许可', effect: ['设备状态 = 已许可'], basis: [lifecycle.evidence] });
  const repair = { request: 'fix-state-source', at: 'r1', mode: 'apply', intents: [
    { id: 'retire', op: 'withdraw', group: 'intake', target: findRef(oldState, 'mistaken'), reason: '入库有明确的前态', basis: [lifecycle.evidence] },
    define('actual', { target, entry: 'state', values: '待许可, 已许可', basis: [lifecycle.evidence] }), transition,
  ] };
  const fixed = successful(beforeState, repair);
  const saved = revisions(next(beforeState, fixed, 'r2').histories.find(history => history.task.item === item).submissions).current.inventory;
  assert.deepEqual(saved.filter(row => row.kind === 'state').map(row => row.values), [['待许可', '已许可']]);
  assert.equal(saved.find(row => row.kind === 'exit').observedEffect.state, '已许可');
  for (const counterexample of [{ ...transition, state: '已许可', effect: ['设备状态 = 待许可'] },
    { ...transition, state: '已许可' }, { ...transition, basis: [resultOnly.evidence] },
    { ...transition, basis: [ambiguousState.evidence] }]) {
    const attempts = compileWrite(beforeState, { ...repair, intents: [...repair.intents.slice(0, -1), counterexample] });
    assert.equal(attempts[0].items.at(-1).status, 'needs_evidence');
    assert.equal(attempts[0].submissions.length, 0);
  }
});

test('a second work item can only bind the corrected clearance, including when its position changes', () => {
  const other = histories.find(history => history.task.item !== item).task.item;
  const owner = firstWrite.intents.find(row => row.id === 'o');
  const action = firstWrite.intents.find(row => row.id === 'a');
  const exit = firstWrite.intents.find(row => row.id === 'x2');
  for (const oldBasis of [first.evidence, second.evidence]) {
    const original = successful(context, { request: 'partial-action', at: 'r0', mode: 'apply', intents: [owner,
      { ...action, axis: ['方式 = 自助柜'], basis: [oldBasis] },
    ] });
    const after = next(context, original, 'r1');
    const target = findRef(original, 'o');
    const changed = successful(after, { request: 'correct-in-a-use-in-b', at: 'r1', mode: 'apply', intents: [
      { id: 'retire', op: 'withdraw', group: 'repair', target: findRef(original, 'a'), reason: '按实际动作范围补齐', basis: [first.evidence] },
      { ...action, target, group: 'repair' },
      { ...exit, target, group: 'repair', item: other },
    ] });
    const current = next(after, changed, 'r2');
    for (const work of [item, other]) {
      const rows = revisions(current.histories.find(history => history.task.item === work).submissions).current.inventory;
      assert.deepEqual(rows.filter(row => row.kind === 'event').map(row => row.conditions.方式.named), [['窗口', '自助柜']]);
    }
  }
});

test('prose state transitions require a separately identifiable prior and resulting state', () => {
  for (const [text, from, to] of [['由待许可变为已许可', '待许可', '已许可'],
    ['处于待许可时，验收后成为已许可', '待许可', '已许可'], ['起初 PENDING，收到 approve 后改为 OPEN', 'PENDING', 'OPEN'],
    ['from PENDING to OPEN', 'PENDING', 'OPEN']]) {
    const domain = [from, to];
    assert.equal(exitEvidenceGap([text], {}, { state: to }, {}, [from], domain), undefined, text);
    assert.ok(exitEvidenceGap([text], {}, { state: from }, {}, [to], domain), text);
  }
  for (const text of ['PENDING and OPEN', '起初 PENDING 或 OPEN，之后改为 OPEN', '收到 approve 后改为 OPEN']) {
    assert.ok(exitEvidenceGap([text], {}, { state: 'OPEN' }, {}, ['PENDING'], ['PENDING', 'OPEN']), text);
  }
});

test('an English phrase preserves word spacing and sentence punctuation without matching parts of identifiers', () => {
  assert.equal(literal('Use the front  desk when it opens.', 'front desk'), true);
  assert.equal(literal('The known return is OK.', 'OK'), true);
  assert.equal(literal('The front desktop is powered on.', 'front desk'), false);
  assert.equal(literal('The existing state is REJECTED.', 'reject'), false);
  assert.equal(literal('The sent type is grant.requested.v1.', 'grant.requested'), false);
  assert.equal(literal('The sent type is grant.requested.v1.', 'grant.requested.v1'), true);
  assert.equal(literal('The channel is non-local.', 'local'), false);
});

test('rule text belongs to its branch and withdrawal removes an empty candidate rule', () => {
  const first = successful(context, { ...firstWrite, intents: firstWrite.intents.map(row => row.op === 'rule' ?
    { ...row, text: '自助柜的电子记录。' } : row) });
  const after = next(context, first, 'r1');
  const rule = firstWrite.intents.find(row => row.op === 'rule');
  const added = successful(after, { request: 'window-text', at: 'r1', mode: 'apply', intents: [{ ...rule, target: findRef(first, 'o'),
    use: findRef(first, 'u'), exit: findRef(first, 'x1'), when: ['方式 = 窗口'], effect: ['纸质签收适用范围 = 仅窗口'],
    text: '窗口使用纸签条。',
  }] });
  const both = next(after, added, 'r2');
  assert.deepEqual(new Set(rulePage(both).claims.map(row => row.text)), new Set(['自助柜的电子记录。', '窗口使用纸签条。']));
  const corrected = successful(both, { request: 'correct-only-text', at: 'r2', mode: 'apply', intents: [
    { id: 'fix', op: 'replace', target: findRef(added, 'r'), text: '纸质签收条限窗口使用。', basis: [second.evidence] },
  ] });
  const changed = next(both, corrected, 'r3');
  assert.deepEqual(new Set(rulePage(changed).claims.map(row => row.text)), new Set(['自助柜的电子记录。', '纸质签收条限窗口使用。']));
  const deleted = successful(after, { request: 'withdraw-branch', at: 'r1', mode: 'apply', intents: [
    { id: 'withdraw', op: 'withdraw', target: findRef(first, 'r'), reason: '撤回此分支', basis: [second.evidence] },
  ] });
  const final = next(after, deleted, 'r2');
  assert.ok(!mergeProductionCandidates(final.histories, []).added.some(row => row.after.type === 'BusinessRule'));
  assert.equal(rulePage(after).claims.length, 1);
});

test('scoped statelessness is compatible with other states and documentary claims keep their owner', () => {
  const initial = structuredClone(firstWrite);
  initial.intents.find(row => row.id === 'c').kind = 'document';
  initial.intents.find(row => row.id === 's').event = '发放设备';
  initial.intents.splice(-1, 0, { id: 'asset-state', op: 'inventory', group: 'issue', entry: 'state',
    target: '@o', scope: '入库审批', event: '入库', values: '待许可、已许可', basis: [lifecycle.evidence] });
  const after = next(context, successful(context, initial), 'r1');
  const checks = review(after.histories, [], true).checks.grid;
  assert.equal(checks.no_state.length, 0);
  assert.equal(checks.holes.filter(hole => hole.event === '发放设备').length, 1);
  const record = mergeProductionCandidates(after.histories, []).added.find(row => row.after.name === '设备交付').after;
  assert.deepEqual(record.states.map(state => state.id).sort(), ['已许可', '待许可']);
  assert.equal(record.claims[0].status, 'document_only');
});

test('a sentence containing two paths cannot witness an effect across paths', () => {
  const request = structuredClone(firstWrite);
  const exit = request.intents.find(row => row.id === 'x2');
  exit.when = ['方式 = 窗口'];
  exit.basis = [singleSentence.evidence];
  const [group] = compileWrite(context, request);
  assert.equal(group.items.find(row => row.id === 'x2').status, 'needs_evidence');
  assert.equal(group.submissions.length, 0);
});

test('execution records keep the initial state, decision, return, and resulting state distinct', () => {
  const basis = [transitions.evidence];
  const intent = (id, op, fields) => ({ id, op, group: 'transition', item, basis, ...fields });
  const base = [
    intent('owner', 'object', { name: '设备许可', type: 'Capability', basis: [second.evidence] }),
    intent('action', 'inventory', { entry: 'action', target: '@owner', scope: '实际决策', event: '处理许可', axis: ['决定 = approve, reject'] }),
    intent('domain', 'inventory', { entry: 'state', target: '@owner', scope: '实际决策', values: 'NONE, PENDING, OPEN, REJECTED' }),
  ];
  const exit = (id, condition, state, effect) => intent(id, 'inventory', { entry: 'exit', target: '@owner', event: '处理许可',
    scope: '实际决策', when: ['决定 = ' + condition], state, effect });
  const approved = exit('approved', 'approve', 'PENDING', ['返回 = HANDLED', '设备状态 = OPEN']);
  const late = exit('late', 'approve', 'REJECTED', ['返回 = IGNORED']);
  const verified = successful(context, { request: 'true-transition', at: 'r0', mode: 'apply', intents: [...base, approved, late] });
  const saved = next(context, verified, 'r1');
  assert.deepEqual(revisions(saved.histories.find(history => history.task.item === item).submissions).current.inventory
    .filter(row => row.kind === 'exit').map(row => [row.exitState[0], row.observedEffect.state]), [['PENDING', 'OPEN'], ['REJECTED', undefined]]);
  for (const bad of [exit('bad', 'approve', 'OPEN', ['返回 = HANDLED', '设备状态 = OPEN']),
    exit('bad', 'reject', 'REJECTED', ['返回 = IGNORED']), exit('bad', 'reject', 'NONE', ['返回 = PENDING', '设备状态 = PENDING'])]) {
    const [result] = compileWrite(context, { request: 'false-transition', at: 'r0', mode: 'apply', intents: [...base, bad] });
    assert.equal(result.items.at(-1).status, 'needs_evidence');
    assert.equal(result.submissions.length, 0);
  }
  const reopened = exit('reopened', 'approve', 'NONE', ['返回 = HANDLED', '设备状态 = OPEN']);
  const choices = successful(context, { request: 'states-for-draft', at: 'r0', mode: 'apply', intents: [
    ...base, intent('use', 'object', { name: '设备审批', type: 'Scenario', basis: [first.evidence] }), approved, reopened,
  ] });
  const formed = next(context, choices, 'r1');
  const draft = openWriteDraft(formed, { event: '处理许可' });
  const selected = successful(formed, { request: 'choose-two-states', at: 'r1', mode: 'apply', intents: [
    { id: 'both', op: 'select', target: draft.options[0].ref, at: draft.at, use: findRef(choices, 'use'), name: '设备许可结果' },
  ] });
  const rule = rulePage(next(formed, selected, 'r2'));
  assert.deepEqual(rule.claims.map(clause => clause.state[0]).sort(), ['NONE', 'PENDING']);
  assert.ok(rule.claims.every(clause => clause.effect.state === 'OPEN'));

  const seed = successful(formed, { request: 'guarded-branch', at: 'r1', mode: 'apply', intents: [{
    id: 'rule', op: 'rule', target: findRef(choices, 'owner'), use: findRef(choices, 'use'), name: '设备许可结果',
    scope: '实际决策', event: '处理许可', state: 'PENDING', when: ['决定 = approve'], effect: approved.effect,
    exit: findRef(choices, 'approved'), basis, text: '只说明审核中的设备。',
  }] });
  const submission = seed[0].submissions[0];
  const stored = JSON.parse(submission.raw);
  const branch = stored.claims.find(row => row.form === 'rule').detail.branches[0];
  Object.assign(branch, { premises: ['审核前提'], depends_on: ['登记依据'], order: '先取得审核结论' });
  submission.raw = JSON.stringify(stored);
  submission.proposal = validate(formed.histories.find(row => row.task.item === submission.item), submission.raw,
    undefined, { baseline: [], dependencies: submission.dependencies });
  const guarded = next(formed, seed, 'r2');
  const option = openWriteDraft(guarded).options.find(option => option.premises?.length);
  assert.deepEqual(option.premises, ['审核前提']);
  assert.deepEqual(option.dependsOn, ['登记依据']);
  assert.equal(option.order, '先取得审核结论');
  const confirm = { id: 'confirm', op: 'select', target: option.ref, at: 'r2', where: ['原状态 = PENDING'] };
  const unchanged = successful(guarded, { request: 'confirm-guard', at: 'r2', mode: 'apply', intents: [confirm] });
  assert.equal(unchanged[0].items[0].status, 'unchanged');
  assert.equal(unchanged[0].submissions.length, 0);
  const cannotExtend = compileWrite(guarded, { request: 'extend-guard', at: 'r2', mode: 'apply', intents: [
    { ...confirm, where: ['原状态 = NONE'] },
  ] });
  assert.equal(cannotExtend[0].items[0].status, 'needs_evidence');
  assert.equal(cannotExtend[0].submissions.length, 0);
});

test('independent exact K field edits accumulate and refresh the business text', () => {
  const original = successful(context, { ...firstWrite, intents: [firstWrite.intents[0], { id: 'capacity', op: 'field',
    group: 'issue', target: '@o', name: '容量', value: '2', unit: '件', basis: [capacity.evidence] }] });
  const changes = mergeProductionCandidates(next(context, original, 'r1').histories, []);
  const registered = { ...context, revision: 'k1', baseline: changes.added.map(({ path, after: record }) => ({ path, record })) };
  const field = writeReferences(registered).find(row => row.kind === 'field' && row.name === '容量');
  const before = registered.baseline.find(page => page.record.fields?.some(row => row.name === '容量')).record;
  const setValue = successful(registered, { request: 'capacity-value', at: 'k1', mode: 'apply', intents: [
    { id: 'value', op: 'replace', target: field.ref, value: '3', basis: [capacity.evidence] },
  ] });
  const withValue = next(registered, setValue, 'k2');
  const setUnit = successful(withValue, { request: 'capacity-unit', at: 'k2', mode: 'apply', intents: [
    { id: 'unit', op: 'replace', target: field.ref, unit: '套', basis: [capacity.evidence] },
  ] });
  const final = next(withValue, setUnit, 'k3');
  const delta = mergeProductionCandidates(final.histories, final.baseline).modified.find(row => row.id === before.id);
  assert.equal(delta.before.fields[0].value, '2');
  assert.equal(delta.after.fields[0].value, '3');
  assert.equal(delta.after.fields[0].unit, '套');
  assert.equal(delta.after.fields[0].text, '容量 = 3 套');
});

test('field edits recheck exact readers and withdrawals respect the final group and prepared combination', () => {
  const owner = 'object.import-view';
  const field = { id: 'field.columns', name: '导入字段', kind: 'observation', scope: '原格式', value: '批次、挂签', evidence: [] };
  const sameName = { ...field, id: 'field.other-columns', scope: '另一协议' };
  const otherSlot = { ...field, id: 'field.status', name: '审核状态' };
  const approved = { ...field, id: 'field.approved', name: '获批列', kind: 'requirement' };
  const page = (id, data) => ({ path: 'kb/' + id + '.md', record: { id, type: 'Capability', name: id,
    identity: { namespace: 'fixture', key: id, period: 'initial' }, evidence: [], ...data } });
  const reader = (id, dependency) => page(id, { claims: [{ id: 'claim.import', label: id, kind: 'observation', scope: '核列',
    text: id, evidence: [], depends_on: [dependency] }] });
  const edit = (id, op, target, fields) => ({ id, op, target, group: 'field-edit', basis: [second.evidence], ...fields });
  function setup(ref) {
    const baseline = [page(owner, { fields: [field, otherSlot, approved] }), page('object.other-import', { fields: [sameName] }),
      reader('object.reader', ref), reader('object.unrelated', 'object.other-import.导入字段'),
      reader('object.unchanged-field-reader', owner + '/fields/' + otherSlot.id)];
    const registered = { ...context, baseline, revision: 'field-0' };
    const refs = writeReferences(registered);
    return { registered, ref: (kind, name, scope) => refs.find(row => row.kind === kind && row.name === name &&
      (scope === undefined || row.scope === scope)).ref };
  }
  for (const reference of [owner + '/fields/' + field.id, owner + '/' + field.id, field.id, owner + '.' + field.name]) {
    const { registered, ref } = setup(reference);
    const fieldRef = ref('field', field.name, field.scope);
    const input = { request: 'change-field', at: registered.revision, mode: 'apply' };
    const removing = edit('remove', 'withdraw', fieldRef, { reason: '停止提供旧列' });
    const recreated = edit('new-field', 'field', ref('object', owner), { name: '原导入列', scope: field.scope, value: field.value });
    for (const intents of [[removing], [removing, recreated]]) {
      const [held] = compileWrite(registered, { ...input, intents });
      assert.equal(held.items[0].status, 'needs_evidence', JSON.stringify(held.items));
      assert.match(held.items[0].reason, /已登记依赖/);
      assert.equal(held.submissions.length, 0);
    }

    const saved = successful(registered, { ...input, intents: [edit('replace', 'replace', fieldRef, { value: '批次、封签' })] });
    const current = next(registered, saved, 'field-1');
    const changes = mergeProductionCandidates(current.histories, registered.baseline);
    const after = changes.modified.find(row => row.id === owner).after;
    assert.equal(after.fields.find(row => row.name === field.name).id, field.id);
    assert.deepEqual(after.fields.find(row => row.id === otherSlot.id), otherSlot);
    assert.ok(changes.affected.includes('object.reader'));
    assert.ok(changes.retest.includes('object.reader/claim.import'));
    assert.ok(!changes.affected.includes('object.unrelated'));
    assert.ok(!changes.retest.includes('object.unchanged-field-reader/claim.import'));

    const retire = edit('retire-dependency', 'withdraw', ref('claim', 'object.reader'), { reason: '停止依赖旧列' });
    for (const intents of [[retire, removing], [removing, retire]]) {
      const accepted = successful(registered, { ...input, intents });
      const final = mergeProductionCandidates(next(registered, accepted, 'field-1').histories, registered.baseline);
      assert.ok(!final.modified.find(row => row.id === owner).after.fields.some(row => row.id === field.id));
      const held = selectPreparation(registered.baseline, [...final.added, ...final.modified], ['object.reader']);
      assert.ok(held.limits.some(limit => limit.id === owner && limit.reason === 'still_referenced'));
      assert.ok(held.records.find(row => row.id === owner).fields.some(row => row.id === field.id));
    }

    const [rename] = compileWrite(registered, { ...input, intents: [edit('rename', 'rename', fieldRef, { name: '旧列' })] });
    assert.equal(rename.items[0].status, 'unsupported');
    assert.match(rename.items[0].reason, /对象.*replace/);
    const [governed] = compileWrite(registered, { ...input, intents: [edit('approved', 'replace', ref('field', approved.name), { text: '改列' })] });
    assert.equal(governed.items[0].status, 'unsupported');
  }
});

for (const sample of ['condition', 'premise']) test('local ' + sample + ' is not a cross-page field dependency', () => {
  const owner = 'object.partner';
  const member = sample === 'condition' ? 'channel' : 'valid';
  const field = { id: member, name: '旧字段', kind: 'observation', scope: '旧格式', value: '原值', evidence: [] };
  const other = 'rule.independent';
  const point = sample === 'condition' ? { conditions: { channel: { named: ['柜台'] } } } :
    { premises: [{ id: member, text: '本页核准前提', evidence: [] }] };
  const clause = { id: 'case', label: '独立规则', kind: 'observation', scope: '独立处理', text: '旧说明', evidence: [],
    ...(sample === 'condition' ? { when: { channel: '柜台' } } : { premises: [member], depends_on: [member] }) };
  const baseline = [
    { path: 'kb/partner.md', record: { id: owner, type: 'Capability', name: '旧格式', evidence: [], fields: [field] } },
    { path: 'kb/independent.md', record: { id: other, type: 'BusinessRule', name: '独立处理', evidence: [], claims: [clause], ...point } },
  ];
  const registered = { ...context, baseline, revision: 'field-local' };
  const target = writeReferences(registered).find(row => row.kind === 'field' && row.name === field.name).ref;
  const intent = { id: 'field', target, basis: [second.evidence] };
  const request = { request: 'local-' + sample, at: registered.revision, mode: 'apply' };
  const changed = successful(registered, { ...request, intents: [{ ...intent, op: 'replace', value: '已核订正' }] });
  const result = mergeProductionCandidates(next(registered, changed, 'field-next').histories, baseline);
  assert.ok(!result.affected.includes(other), JSON.stringify(result.affected));
  assert.ok(!result.retest.includes(other + '/case'));
  const withdrawn = successful(registered, { ...request, intents: [{ ...intent, op: 'withdraw', reason: '旧字段停用' }] });
  const removed = mergeProductionCandidates(next(registered, withdrawn, 'field-next').histories, baseline);
  assert.deepEqual(removed.modified.find(row => row.id === owner).after.fields, []);
});

test('a competing exact field edit receives a revision diagnostic without a dependency claim', () => {
  const work = histories.find(row => row.task.item === item);
  const other = histories.find(row => row.task.item !== item);
  const field = { id: 'field.columns', name: '导入字段', kind: 'observation', scope: '原格式', value: '原列', evidence: [] };
  const baseline = [{ path: 'kb/import.md', record: { id: 'object.import', type: 'Capability', name: '导入', evidence: [], fields: [field] } }];
  const registered = { ...context, histories: [work, other], baseline, revision: 'competing-0' };
  const target = writeReferences(registered).find(row => row.kind === 'field').ref;
  const args = { at: registered.revision, mode: 'apply' };
  const first = successful(registered, { ...args, request: 'first-field-edit', intents: [
    { id: 'edit', op: 'replace', target, value: '已核新列', basis: [second.evidence], item },
  ] });
  const accepted = next(registered, first, 'competing-1');
  const [held] = compileWrite(accepted, { ...args, at: accepted.revision, request: 'second-field-edit', intents: [
    { id: 'withdraw', op: 'withdraw', target, reason: '停用旧字段', basis: [second.evidence], item: other.task.item },
  ] });
  assert.equal(held.items[0].status, 'needs_evidence');
  assert.match(held.items[0].reason, /编辑影响的业务位置或依赖尚未核实/);
  assert.doesNotMatch(held.items[0].reason, /仍有已登记依赖/);
});

test('code with an ordinary call preserves a known return and marks unresolved call effects', () => {
  const scanned = task.inventory.find(row => row.kind === 'exit' && row.path === 'hold.mjs');
  const codeItem = task.items.find(item => item.rows.includes(scanned.id)).item;
  const code = readRange('hold.mjs', '1-4', codeItem);
  const updated = { ...context, revision: 'code', item: codeItem,
    histories: runtime.production.state.histories(task.workspace, task.task, undefined, true) };
  const intent = { id: 'code', op: 'rule', group: 'known-return', target: '@owner', use: '@scenario', name: '暂存请求',
    kind: 'implementation', scope: '暂存请求返回', event: 'hold', exit: scanned.id, state: 'stateless', effect: ['返回 = OK'], basis: [code.evidence] };
  const request = { request: 'known-code-result', at: 'code', mode: 'apply', intents: [
    { id: 'owner', op: 'object', item: codeItem, group: 'known-return', type: 'Capability', name: '暂存处理', basis: [second.evidence] },
    { id: 'scenario', op: 'object', item: codeItem, group: 'known-return', type: 'Scenario', name: '请求暂存', basis: [first.evidence] },
    { id: 'action', op: 'inventory', item: codeItem, group: 'known-return', entry: 'action', target: '@owner', scope: intent.scope,
      event: 'hold', basis: [code.evidence] },
    { id: 'state', op: 'inventory', item: codeItem, group: 'known-return', entry: 'state', target: '@owner', scope: intent.scope,
      event: 'hold', state: 'stateless', reason: '只核此返回作用点，调用后果另核', basis: [code.evidence] },
    intent,
  ] };
  const saved = successful(updated, request);
  assert.ok(saved[0].gaps.some(gap => gap.includes('未说明调用后果')));
  const contrary = compileWrite(updated, { ...request, intents: request.intents.map(row => row === intent ? { ...row, effect: ['返回 = NO'] } : row) });
  assert.equal(contrary[0].items.find(row => row.id === intent.id).status, 'contradiction');
  assert.equal(contrary[0].submissions.length, 0);
});

test('the selected exit chooses the work item and binds the other item at its exact revision', () => {
  const other = histories.find(history => history.task.item !== item).task.item;
  const both = { ...context, revision: 'two', histories: runtime.production.state.histories(task.workspace, task.task, undefined, true) };
  const intents = firstWrite.intents.map(row => ['s', 'x1', 'x2'].includes(row.id) ? { ...row, item: other } : row);
  const saved = successful(both, { ...firstWrite, request: 'two-items', at: 'two', intents });
  assert.deepEqual(new Set(saved[0].submissions.map(row => row.item)), new Set([item, other]));
  assert.ok(saved[0].guards.some(guard => guard.item === item));
  const branch = saved[0].items.find(row => row.id === 'r');
  assert.equal(branch.item, other);
  assert.equal(rulePage(next(both, saved, 'two-after')).claims[0].stage, '交付');
});

test('repeated cross-item evidence keeps one dependency guard without repeating work-item evaluation', () => {
  function compile(count) {
    const root = { workspace: 'gallery-workspace', task: 'gallery-guide', goal: '编写展厅导览须知', version: 'fixture',
      guide: 'fixture', knowledge: { status: 'not_configured' } };
    const source = { id: 'guide', root: 'guide', kind: 'directory' };
    const definition = evidence(root.task, source.id, 'guide.md', '1-1', 'v1', '展厅导览由服务台登记。');
    const routes = evidence(root.task, source.id, 'guide.md', '2-2', 'v1', '团体与个人分别登记。');
    let dependencyEvaluations = 0;
    const tracked = Object.defineProperty({ ...source }, 'limits', { get() {
      dependencyEvaluations++;
      return [];
    } });
    const holder = { task: { ...root, item: 'material', sources: [tracked] }, observations: [definition, routes], submissions: [] };
    const writer = { task: { ...root, item: 'draft', sources: [source] }, observations: [], submissions: [] };
    const basis = [definition.id, routes.id];
    const groups = successful({ histories: [writer, holder], baseline: [], revision: 'draft' }, {
      request: 'gallery-notes', at: 'draft', mode: 'apply', intents: [
        { id: 'owner', op: 'object', item: 'draft', group: 'guide', name: '展厅导览', type: 'Capability', basis },
        ...Array.from({ length: count }, (_, index) => ({ id: 'claim-' + index, op: 'claim', item: 'draft', group: 'guide',
          target: '@owner', text: '导览登记位置 ' + (index + 1) + ' 待核对。', basis })),
        { id: 'follow-up', op: 'note', item: 'draft', text: '另核下一次接待安排。', basis },
      ],
    });
    const evaluations = dependencyEvaluations;
    const { input, revision } = advance(holder).next;
    assert.deepEqual(groups[0].guards.filter(guard => guard.item === 'material'), [{ item: 'material', input, revision }]);
    assert.deepEqual(groups[1].guards.map(guard => [guard.item, guard.revision]), [['draft', 1]]);
    for (const group of groups) {
      assert.deepEqual(group.submissions[0].dependencies, [definition, routes]);
    }
    const { claims } = JSON.parse(groups[0].submissions[0].raw);
    assert.deepEqual(claims.map(claim => claim.evidence), Array.from({ length: count + 1 }, () => basis));
    assert.deepEqual(groups.map(group => group.submissions[0].proposal.revision), [0, 1]);
    assert.deepEqual(groups[1].requires, ['guide']);
    return evaluations;
  }

  assert.equal(compile(4), compile(1));
});

test('an old rule keeps its guard, dependent branch, and public limitation after an exact text correction', () => {
  const exit = task.inventory.find(row => row.kind === 'exit' && row.path === 'hold.mjs');
  const work = task.items.find(item => item.rows.includes(exit.id)).item;
  const original = readRange('hold.mjs', '1-4', work);
  const evidence = [original.evidence];
  const legacy = { workspace: task.workspace, task: task.task, item: work, input: original.input, revision: original.revision,
    inventory: [{ id: 'old-action', kind: 'event', by: 'read', name: 'hold', on: 'item', evidence, conditions: {} }],
    claims: [{ subject: '旧暂存规则', form: 'rule', kind: 'implementation', scope: '暂存', text: '旧说明', evidence, detail: {
      applies_to: 'usage', controls: 'item', stateless: '只核暂存结果',
      branches: [{ id: 'old', event: 'hold', exit: exit.id, when: {}, effect: { state: 'unchanged', returns: 'OK', sends: [] },
        premises: ['已核的原登记守卫'], evidence },
      { id: 'sibling', event: 'hold', exit: exit.id, when: {}, effect: { state: 'unchanged', returns: 'OK', sends: [] },
        depends_on: ['old'], evidence }],
      unknown: [{ id: 'limit', text: '调用后果仍待核', affects: ['old', 'sibling'], evidence }],
    } }],
  };
  const submitted = call(['submit', task.task, '--item', work, '--file', '-'], JSON.stringify(legacy));
  assert.equal(submitted.revision, original.revision + 1, JSON.stringify(submitted));
  const old = { ...context, item: work, revision: 'legacy', histories: runtime.production.state.histories(task.workspace, task.task, undefined, true) };
  const reference = writeReferences(old).filter(row => row.kind === 'rule' && row.name === '旧暂存规则')[0];
  const corrected = successful(old, { request: 'legacy-text', at: 'legacy', mode: 'apply', intents: [
    { id: 'correct', op: 'replace', target: reference.ref, text: '补足返回范围说明。', basis: evidence },
  ] });
  const after = next(old, corrected, 'legacy-new').histories.find(history => history.task.item === work);
  const rule = revisions(after.submissions).current.claims.find(row => row.subject === '旧暂存规则');
  const newer = rule.detail.branches.find(row => row.text === '补足返回范围说明。');
  assert.deepEqual(newer.premises, ['已核的原登记守卫']);
  assert.deepEqual(rule.detail.unknown[0].affects, [newer.id, 'sibling']);
  assert.deepEqual(rule.detail.branches.find(row => row.id === 'sibling').depends_on, [newer.id]);
});

test('public write binds a saved local object from unnumbered prose and preserves cross-item use in prepare', async () => {
  const w = join(root, 'public-authoring');
  const k = join(root, 'public-knowledge');
  mkdirSync(k);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  execFileSync('git.exe', ['init', '-q', '-b', 'main', '--template='], { cwd: k,
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  buildWorkspace(w);
  const cli = assemble(w, { version: 'public-anchoring-test' });
  const config = { format: 1, sources: [{ id: 'office', kind: 'directory', root: source }],
    knowledge: { id: 'office-test', root: k, ref: 'refs/heads/main' }, authoring: { identity: context.identity } };
  assert.equal(cli(['init', '--config-file', '-', '--apply'], JSON.stringify(config)).result, 'applied');
  const started = cli(['build', '--source', 'office', '--goal-file', '-'], '复核工具领取凭证的维护位置');
  const localTask = started.task;
  const main = started.next.item;
  const other = started.items.find(row => row.item !== main).item;
  const read = (item, line) => cli(['read', localTask, '--item', item, '--source', 'office', '--path', 'ownership.md',
    '--lines', line + '-' + line]).evidence;
  const definition = read(main, 1);
  const use = read(other, 3);
  const review = () => cli(['review', localTask, '--summary']);
  const write = (request, intents) => cli(['write', localTask, '--request-file', '-'], {
    request, at: review().writeRevision, mode: 'apply', intents,
  });
  const intent = (id, op, item, fields) => ({ id, op, group: 'bind', item, ...fields });
  const local = write('unnumbered-local', [
    intent('archive', 'object', main, { name: '签领档案', type: 'Capability', basis: [definition] }),
    intent('check', 'object', other, { name: '用品复核', type: 'Scenario', basis: [use] }),
    intent('claim', 'claim', other, { target: '@archive', text: '签领档案记录工具借出和归还。', basis: [definition] }),
    intent('link', 'link', other, { target: '@check', to: '@archive', relation: 'uses', basis: [use] }),
  ]);
  assert.equal(local.result, 'saved', JSON.stringify(local.items));
  assert.match(local.items[0].reason, /已装.*anchor/);
  assert.ok(!local.changes.added.some(row => row.after.type === 'Capability'));
  const target = local.items[0].ref;
  const anchor = intent('anchor-archive', 'object', main, { target, basis: [definition], anchor: '记录工具借出和归还' });
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  let deniedWork = other;
  const grants = new Set();
  const managed = assembleManagedWorkspace(w, { version: 'public-anchoring-test', authoring: { identity: context.identity } },
    { select: inactive, recheck: inactive }, { conventionWorkspaceV: 1, grant(pin) {
      grants.add(pin.item);
      return pin.item === deniedWork ? undefined : { actor: 'guide-reader', scope: 'authoring-test' };
    } });
  const forbidden = await managed.write(localTask, { request: 'hold-private-dependent',
    at: (await managed.run(['review', localTask, '--summary'])).writeRevision, mode: 'apply', intents: [anchor] });
  assert.equal(forbidden.items[0].status, 'denied', JSON.stringify(forbidden.items));
  assert.ok(!JSON.stringify(forbidden).includes(other));
  assert.ok(!JSON.stringify(forbidden).includes(local.items[1].ref));
  deniedWork = undefined;
  for (const [id, invalid] of [['not-original', { ...anchor, anchor: '私设档案规则' }],
    ['one-time', { ...anchor, anchor: '713003' }], ['name-only', { ...anchor, target: '签领档案' }],
    ['other-passage', { ...anchor, basis: [use], anchor: '用品复核场景会核对签领档案' }]]) {
    const blocked = write(id, [invalid]);
    assert.equal(blocked.result, 'blocked', JSON.stringify(blocked.items));
    assert.match(blocked.items[0].reason, /原文|basis|同一版材料|实例编号|短号|多个当前/);
  }
  const partial = write('only-one-side', [anchor]);
  assert.equal(partial.items[0].status, 'needs_evidence', JSON.stringify(partial.items));
  assert.ok(partial.items[0].choices.some(choice => choice.ref === local.items[1].ref));
  assert.equal(review().writeRevision, local.revision);

  const third = started.items.find(row => row.item !== main && row.item !== other).item;
  const unused = started.items.find(row => ![main, other, third].includes(row.item)).item;
  const anchorUse = intent('anchor-use', 'object', other, { target: local.items[1].ref, basis: [use], anchor: '用品复核场景会核对签领档案' });
  const newClaim = intent('new-claim', 'claim', third, { target, basis: [definition], text: '签领档案也用于查看归还。' });
  const rename = intent('name', 'rename', main, { target, basis: [definition], name: '工具签领档案' });
  const forward = [anchor, anchorUse, newClaim, { ...rename, target: '@anchor-archive' }];
  const reverse = [rename, newClaim, anchor, anchorUse];
  const managedWrite = async (request, intents, mode) => managed.write(localTask, {
    request, at: (await managed.run(['review', localTask, '--summary'])).writeRevision, mode, intents,
  });
  for (const [index, intents] of [forward, reverse].entries()) {
    const preview = await managedWrite('anchor-order-' + index, intents, 'preview');
    assert.ok(preview.items.every(row => row.status === 'preview'), JSON.stringify(preview.items));
    const record = preview.changes.added.find(row => row.after.name === '工具签领档案').after;
    assert.ok(record.claims.some(claim => claim.text === newClaim.text));
    assert.equal(preview.items.find(row => row.id === 'name').ref, preview.items.find(row => row.id === 'anchor-archive').ref);
  }
  const completed = await managedWrite('anchor-both-sides', reverse, 'apply');
  assert.equal(completed.result, 'saved', JSON.stringify(completed.items));
  assert.ok(completed.items[0].ref && completed.items[0].ref !== target);
  assert.ok(!grants.has(unused), 'untouched scan work does not need a write grant to anchor loaded claims');
  assert.deepEqual(new Set(completed.groups[0].steps.map(step => step.item)), new Set([main, other, third]));
  const archive = completed.changes.added.find(row => row.after.name === '工具签领档案').after;
  const check = completed.changes.added.find(row => row.after.name === '用品复核').after;
  assert.ok(archive.identity);
  assert.ok(archive.claims.some(claim => claim.text === '签领档案记录工具借出和归还。'));
  assert.ok(check.links.some(link => link.rel === 'uses' && link.to === archive.id));
  const origin = cli(['read', localTask, '--result', main, '--revision', '1']).content.claims.find(row => row.form === 'object');
  assert.equal(origin.detail.identity, undefined);
  const prepared = cli(['prepare', localTask]);
  assert.equal(prepared.result, 'prepared', JSON.stringify(prepared.gaps));
  const patch = readFileSync(join(w, prepared.patch), 'utf8');
  assert.match(patch, /签领档案记录工具借出和归还/);
  assert.match(patch, /签领档案也用于查看归还/);
  assert.match(patch, /rel: uses/);

  assert.equal(cli(['init', '--config-file', '-', '--apply'], JSON.stringify({ ...config, authoring: null })).result, 'applied');
  const noPolicy = write('no-strategy', [intent('local', 'object', main, { name: '待辨别的职责', type: 'Capability', basis: [definition] })]);
  assert.equal(noPolicy.items[0].status, 'saved');
  assert.match(noPolicy.items[0].reason, /没有可用身份登记策略/);
});
