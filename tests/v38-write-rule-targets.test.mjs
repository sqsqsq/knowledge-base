import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { load, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';

const source = 'labels';
const event = '核对夹签';
const scope = '登记时的夹签状态';
const name = '夹签核对规则';
const original = '有夹签时接受登记。';
const unchanged = '无夹签时暂停登记。';

function actions(group, item, target, frames) {
  const common = { group, item, op: 'inventory', target, scope, event };
  return [
    { ...common, id: 'operation', entry: 'action', axis: ['夹签 = true, false'], basis: frames },
    { ...common, id: 'state', entry: 'state', state: 'stateless', reason: '此核对仅依夹签，不依赖原状态', basis: [frames[0]] },
    ...frames.map((proof, index) => ({ ...common, id: 'exit-' + index, entry: 'exit', when: [index ? '夹签 = false' : '夹签 = true'],
      effect: [index ? '返回 = HOLD' : '返回 = OPEN'], basis: [proof] })),
  ];
}

test('a formal rule replacement occupies its target until the candidate branch is withdrawn', async t => {
  const products = unpackProducts(t);
  const sandbox = products.sandbox('clips');
  const { run, root, w } = sandbox;
  const first = join(root, 'first.jsonl');
  const second = join(root, 'second.jsonl');
  const guide = join(root, 'guide.md');
  const frames = writer => [true, false].map(clipped => JSON.stringify({ 动作: event, 夹签: clipped, 阶段: '核验',
    result: clipped ? 'OPEN' : 'HOLD', 记录: writer })).join('\n') + '\n';
  writeFileSync(first, frames('来自入口') + JSON.stringify({ 动作: event, 夹签: true, 阶段: '复审', result: 'OPEN' }) + '\n');
  writeFileSync(second, frames('来自窗口'));
  writeFileSync(guide, '# 夹签登记\n\n核对夹签负责区分能否登记。\n封套交接以本次核对的结果为准。\n');
  sandbox.init([sandbox.source(source, { 'first.jsonl': first, 'second.jsonl': second, 'guide.md': guide })]);

  const start = goal => run(['build', '--source', source, '--goal-file', '-'], goal);
  const read = (task, item, path, lines) => run(['read', task, '--item', item, '--source', source, '--path', path,
    ...(lines ? ['--lines', lines] : [])]).evidence;
  const proofs = (task, item, path) => [read(task, item, path, '1-1'), read(task, item, path, '2-2')];
  const write = (task, request, intents, mode = 'apply', at = run(['review', task, '--summary']).writeRevision) =>
    run(['write', task, '--request-file', '-'], { request, at, mode, intents });

  const seed = start('建立夹签核对与封套交接');
  const item = seed.next.item;
  const basis = read(seed.task, item, 'guide.md');
  const old = proofs(seed.task, item, 'first.jsonl');
  const seeded = write(seed.task, 'seed-rule', [
    { id: 'control', group: 'rule', item, op: 'object', name: event, type: 'Capability', anchor: event, basis: [basis] },
    { id: 'use', group: 'rule', item, op: 'object', name: '封套交接', type: 'Scenario', anchor: '封套交接', basis: [basis] },
    ...actions('rule', item, '@control', old),
    ...old.map((proof, index) => ({ id: 'rule-' + index, group: 'rule', item, op: 'rule', target: '@control',
      use: '@use', name, event, scope, kind: 'implementation', state: 'stateless', exit: '@exit-' + index,
      when: [index ? '夹签 = false' : '夹签 = true'], effect: [index ? '返回 = HOLD' : '返回 = OPEN'],
      text: index ? unchanged : original, basis: [proof], stage: '核验', stageBasis: [proof] })),
  ]);
  assert.ok(seeded.items.every(row => row.status === 'saved'), JSON.stringify(seeded.items));
  const prep = run(['prepare', seed.task]);
  assert.equal(prep.result, 'prepared');
  const rule = prep.changes.added.find(row => row.after.type === 'BusinessRule')?.after;
  assert.ok(rule?.claims.some(row => row.text === original));
  const published = await mergePatch(sandbox, seed.task, prep);
  const { identities } = await load(w, 'knowledge/projection/formal-identity');
  const ruleRefs = identities(rule, published);
  const exact = text => ruleRefs.find(row => row.id === rule.id + '/' + rule.claims.find(clause => clause.text === text).id).ref;

  const { productionRuntime } = await load(w, 'api/production-runtime');
  const { workspaceContext } = await load(w, 'app/production/workspace');
  const { loadWriteScope } = await load(w, 'app/production/tasks');
  const { beginWrite, completeWrite } = await load(w, 'app/production/write-service');
  const runtime = productionRuntime(w);
  const store = runtime.production.state.write;

  const editing = start('两处记录分别核对夹签规则');
  const left = editing.next.item;
  const right = editing.items.find(row => row.item !== left)?.item;
  assert.ok(right, JSON.stringify(editing.items));
  const a = proofs(editing.task, left, 'first.jsonl');
  const b = proofs(editing.task, right, 'second.jsonl');
  assert.notDeepEqual(a, b);
  const refs = run(['review', editing.task, '--section', '/writeReferences', '--page-size', '100']);
  const short = refs.review.records.find(({ value }) => value.kind === 'rule' && value.name === original)?.value.ref;
  assert.ok(short);
  const replace = (item, baseline, target, text, index = 0) => [
    ...actions('modify', item, rule.controls, baseline),
    { id: 'replace', group: 'modify', op: 'replace', item, target, text, exit: '@exit-' + index,
      basis: [baseline[index]], stage: '核验', stageBasis: [baseline[index]] },
  ];
  const leftIntents = replace(left, a, exact(original), '入口有夹签可登记。');
  const rightIntents = replace(right, b, short, '窗口有夹签可登记。');
  const at = run(['review', editing.task, '--summary']).writeRevision;
  for (const [key, intents] of [['first', leftIntents], ['second', rightIntents]]) {
    const preview = write(editing.task, 'ready-' + key, intents, 'preview', at);
    assert.equal(preview.items.find(row => row.id === 'replace')?.status, 'preview', JSON.stringify(preview.items));
  }
  const scopeFor = items => loadWriteScope(workspaceContext(runtime), editing.task, items);
  const payload = (request, intents) => ({ request, at, mode: 'apply', intents });
  let winner;
  const interleaved = { ...store, commit(batch) {
    winner = completeWrite(beginWrite(store, scopeFor, payload('left', leftIntents)), scopeFor);
    return store.commit(batch);
  } };
  const losingRequest = payload('right', rightIntents);
  const loser = completeWrite(beginWrite(interleaved, scopeFor, losingRequest), scopeFor);
  const saved = winner.items.find(row => row.id === 'replace');
  assert.equal(saved?.status, 'saved');
  assert.equal(loser.items.find(row => row.id === 'replace')?.status, 'stale_input', JSON.stringify(loser.items));
  const replay = completeWrite(beginWrite(store, scopeFor, losingRequest), scopeFor);
  assert.equal(replay.replay, true);
  assert.deepEqual(replay.items, loser.items);

  const alternateStage = read(editing.task, left, 'first.jsonl', '3-3');
  const beforeRetiming = run(['review', editing.task, '--summary']).writeRevision;
  const competing = [
    { id: 'retime', group: 'modify', op: 'replace', item: left, target: saved.ref,
      text: '入口有夹签可在复审登记。', reason: '以复审原件订正阶段',
      basis: [a[0]], stage: '复审', stageBasis: [alternateStage] },
    ...rightIntents,
  ];
  for (const mode of ['preview', 'apply']) {
    const retimed = write(editing.task, 'retime-and-take-target-' + mode, competing, mode);
    assert.equal(retimed.items.find(row => row.id === 'replace')?.status, 'stale_input', JSON.stringify(retimed.items));
    assert.equal(retimed.items.find(row => row.id === 'retime')?.status, 'blocked', JSON.stringify(retimed.items));
    assert.equal(run(['review', editing.task, '--summary']).writeRevision, beforeRetiming);
  }

  const otherText = '窗口无夹签时仍暂停登记。';
  const other = write(editing.task, 'update-other-branch', replace(right, b, exact(unchanged), otherText, 1));
  assert.equal(other.items.find(row => row.id === 'replace')?.status, 'saved', JSON.stringify(other.items));
  const release = write(editing.task, 'withdraw-replacement', [{ id: 'withdraw', op: 'withdraw', item: left, target: saved.ref,
    reason: '撤回该工作项的候选替换', basis: [a[0]] }]);
  assert.equal(release.items[0].status, 'saved', JSON.stringify(release.items));
  const next = write(editing.task, 'new-replacement', rightIntents);
  assert.equal(next.items.find(row => row.id === 'replace')?.status, 'saved', JSON.stringify(next.items));
  const claims = next.changes.modified.find(row => row.id === rule.id)?.after.claims;
  assert.deepEqual(new Set(claims?.map(row => row.text)), new Set(['窗口有夹签可登记。', otherText]));
  const rightReplacement = next.items.find(row => row.id === 'replace').ref;
  const occupied = write(editing.task, 'still-occupied', leftIntents, 'preview');
  assert.equal(occupied.items.find(row => row.id === 'replace')?.status, 'stale_input', JSON.stringify(occupied.items));
  const transfer = write(editing.task, 'transfer-within-group', [
    { id: 'release', group: 'modify', op: 'withdraw', item: right, target: rightReplacement,
      reason: '同组退让该候选', basis: [b[0]] },
    ...leftIntents.map(intent => intent.op === 'replace' ? { ...intent, target: short } : intent),
  ]);
  for (const id of ['release', 'replace']) {
    assert.equal(transfer.items.find(row => row.id === id)?.status, 'saved', JSON.stringify(transfer.items));
  }
  const transferred = transfer.changes.modified.find(row => row.id === rule.id)?.after.claims;
  assert.deepEqual(new Set(transferred?.map(row => row.text)), new Set(['入口有夹签可登记。', otherText]));

  // Taken back and told again within one task, the clause stays under its own number.
  const again = start('再次核对夹签规则');
  const only = again.next.item;
  const c = proofs(again.task, only, 'first.jsonl');
  const now = run(['review', again.task, '--section', '/writeReferences', '--page-size', '100']).review.records.map(row => row.value);
  const [control, use] = [event, '封套交接'].map(label => now.find(value => value.kind === 'object' && value.name === label).ref);
  const gone = write(again.task, 'gone', [{ id: 'gone', op: 'withdraw', item: only, reason: '误记', basis: [c[0]],
    target: now.find(value => value.kind === 'rule' && value.name === original).ref }]);
  assert.equal(gone.items[0].status, 'saved', JSON.stringify(gone.items));
  const told = write(again.task, 'told-again', [...actions('rule', only, control, c), ...c.map((proof, index) => ({ id: 'rule-' + index, group: 'rule', item: only,
    op: 'rule', target: control, use, name, event, scope, kind: 'implementation', state: 'stateless', exit: '@exit-' + index,
    when: [index ? '夹签 = false' : '夹签 = true'], effect: [index ? '返回 = HOLD' : '返回 = OPEN'],
    text: index ? unchanged : original, basis: [proof], stage: '核验', stageBasis: [proof] }))]);
  assert.match(told.items.find(row => row.id === 'rule-0').reason, /恢复/u, JSON.stringify(told.items));
  const kept = run(['prepare', again.task]);
  const after = kept.changes?.modified?.find(row => row.id === rule.id)?.after.claims ?? rule.claims;
  assert.deepEqual(after.map(row => row.id).sort(), rule.claims.map(row => row.id).sort(), JSON.stringify(kept.changes));
});
