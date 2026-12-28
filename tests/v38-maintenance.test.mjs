import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { author, launch, load, unpackProducts } from './fixtures/v32/workspace.mjs';

const sourceId = 'reference';
const name = '夹页登记';
const goal = '说明夹页登记的准入条件和保存记录。';
const old = '夹页登记时，有编号或签字即可进入清点台。';
const revised = '夹页登记时，编号和签字都齐备才进入清点台，仅具备一项时暂缓。';
const neighbor = '夹页登记完成后仍须保留外袋上的交接号。';

function install(sandbox, knowledge, original) {
  assert.equal(sandbox.run(['init', '--config-file', '-', '--apply'], {
    format: 1, sources: [original], knowledge,
    authoring: { identity: { strategy: 'anchored-local/1', namespace: knowledge.id, period: 'initial' } },
  }).result, 'applied');
}

async function adopt(sandbox, task, prepared) {
  const { assembleManagedWorkspace } = await load(sandbox.w, 'api/managed-workspace');
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  const review = assembleManagedWorkspace(sandbox.w, undefined, { select: inactive, recheck: inactive }, {
    conventionWorkspaceV: 1,
    grant: (_pin, purpose) => purpose === 'review' ? { actor: 'fixture-reviewer', scope: 'synthetic-k' } : undefined,
  });
  const checked = await review.beforeMerge(task, prepared.key);
  assert.equal(sandbox.git('rev-parse', 'HEAD'), checked.base);
  const patch = join(sandbox.w, checked.patch);
  sandbox.git('apply', '--check', patch);
  sandbox.git('apply', patch);
  sandbox.git('add', '--', 'kb');
  sandbox.git('commit', '-qm', 'Adopt checked statements in the isolated knowledge repository');
  return sandbox.git('rev-parse', 'HEAD');
}

function openTask(sandbox) {
  const { run } = sandbox;
  const built = run(['build', '--source', sourceId, '--goal-file', '-'], goal);
  const { task, next: { item } } = built;
  const editor = author(run, task);
  const read = path => run(['read', task, '--item', item, '--source', sourceId, '--path', path, '--lines', '2-2']);
  return { built, task, item, read, ...editor };
}

function claimText(result) {
  return new Set([...result.findings.flatMap(row => row.rule?.text ? [row.rule.text] : []),
    ...result.materials.flatMap(row => (row.record?.claims ?? []).map(clause => clause.text))]);
}

test('installed products show an old version question before the first maintenance write and deliver the correction independently', async t => {
  const products = unpackProducts(t);
  const prior = products.sandbox('intake');
  const current = products.sandbox('maintenance');
  const { isVersionInquiry } = await load(prior.w, 'app/production/use-check');
  const knowledge = { id: prior.label, root: prior.k, ref: 'refs/heads/main' };
  const materials = (sandbox, admission) => {
    const docs = join(sandbox.root, 'material-input');
    mkdirSync(docs);
    const files = { 'registration.txt': admission, 'handover.txt': neighbor };
    for (const [file, statement] of Object.entries(files)) writeFileSync(join(docs, file), `${name}\n${statement}\n`);
    return sandbox.source(sourceId, Object.fromEntries(Object.keys(files).map(path => [path, join(docs, path)])));
  };
  const earlierSource = materials(prior, old);
  install(prior, knowledge, earlierSource);
  const baseline = openTask(prior);
  assert.ok(!baseline.built.useCheck?.items?.some(isVersionInquiry));
  const admission = baseline.read('registration.txt');
  const tracking = baseline.read('handover.txt');
  const initial = baseline.write(baseline.form('initial', [
    ['intake', 'object', { item: baseline.item, type: 'Capability', name, anchor: name, basis: admission.evidence }],
    ['admission', 'claim', { item: baseline.item, target: '@intake', kind: 'observation', text: old, basis: admission.evidence }],
    ['tracking', 'claim', { item: baseline.item, target: '@intake', kind: 'observation', text: neighbor, basis: tracking.evidence }],
  ]));
  assert.equal(initial.result, 'saved', JSON.stringify(initial.items));
  const accepted = prior.run(['prepare', baseline.task]);
  assert.equal(accepted.result, 'prepared', JSON.stringify(accepted.gaps));
  const previousHead = await adopt(prior, baseline.task, accepted);
  const page = accepted.changes.added.find(row => row.after.name === name);
  assert.ok(page);
  writeFileSync(join(products.access, 'kb.targets.json'), JSON.stringify({ format: 1,
    targets: [{ id: knowledge.id, root: knowledge.root, ref: knowledge.ref }] }));
  const readK = (snapshot, question = goal) => {
    const reply = launch(products.base, join(products.access, 'kb-access.cmd'), [],
      JSON.stringify({ v: 1, op: 'context', target: knowledge.id, requestId: 'recipient', question, snapshot }));
    assert.equal(reply.code, 0, JSON.stringify(reply.body));
    assert.equal(reply.body.snapshot, snapshot);
    return reply.body.items.find(row => row.object === page.id);
  };
  const earlier = readK(previousHead);
  assert.ok(earlier?.content.includes(old) && earlier.content.includes(neighbor));
  const oldBasis = earlier.evidence.find(row => row.supports === old && row.ref.startsWith(previousHead + '/evidence.'));
  const neighborBasis = earlier.evidence.find(row => row.supports === neighbor && row.ref.startsWith(previousHead + '/evidence.'));
  assert.ok(oldBasis?.ref && neighborBasis?.ref && oldBasis.ref !== neighborBasis.ref);

  const source = materials(current, revised);
  install(current, knowledge, source);
  const next = openTask(current);
  const { useCheck } = next.built;
  assert.equal(useCheck?.subject, 'baseline');
  const hint = useCheck.items.find(isVersionInquiry);
  assert.ok(hint, JSON.stringify(useCheck));
  assert.equal(hint.after.versionStatus, 'unverified_scope');
  const check = ['try-read', next.task, '--check'];
  const locate = useCheck.next.flatMap(row => row.locate ?? []).find(row => row.id === hint.id);
  const observed = locate ? Object.fromEntries(current.run([...check, '--section', locate.section, '--cursor', locate.cursor,
    '--request-file', '-'], { at: useCheck.at }).review.records.map(row => [row.key, row.value])) : hint;
  assert.equal(observed.id, hint.id);
  assert.equal(observed.after.versionStatus, 'unverified_scope');
  assert.equal(observed.before.text, old);
  assert.ok(observed.before.ref && observed.refs.some(ref => ref.endsWith('/' + oldBasis.ref.split('/').at(-1))));
  assert.ok(observed.refs.every(ref => !ref.endsWith('/' + neighborBasis.ref.split('/').at(-1))));
  assert.equal(observed.outcome, 'unknown');
  assert.equal(useCheck.counts.compared, 0);
  const firstDetails = current.run([...check, '--section', '/items', '--request-file', '-'], { at: useCheck.at }).review.records;
  const firstAnswer = firstDetails.find(row => row.value?.after?.route === 'natural')?.value;
  assert.ok(firstAnswer?.after.formalClaims?.some(claim => claim.text === neighbor));

  const newOriginal = next.read('registration.txt');
  const unchanged = next.read('handover.txt');
  assert.equal(newOriginal.content, revised);
  assert.equal(unchanged.content, neighbor);
  assert.notEqual(newOriginal.version, admission.version);
  assert.equal(unchanged.version, tracking.version);
  const review = next.review();
  const target = review.writeReferences.find(row => row.kind === 'claim' && row.name === old)?.ref;
  assert.ok(target);
  const correction = next.write(next.form('correction', [
    ['admission', 'replace', { item: next.item, target, text: revised, basis: newOriginal.evidence }],
  ], { at: review.writeRevision }));
  assert.equal(correction.result, 'saved', JSON.stringify(correction.items));
  const counterexample = '夹页登记时只有编号没有签字，能进入清点台吗？';
  const control = '夹页登记完成后还需要保留外袋上的交接号吗？';
  const questions = [goal, counterexample, control].map((question, i) => ({ id: 'question-' + i, question, role: '维护者', purpose: 'explain' }));
  const replay = next.trial({ op: 'ask', requestId: 'corrected-view', questions });
  const received = new Map(replay.results.map(row => [row.questionId, claimText(row)]));
  assert.ok(received.get('question-0').has(revised) && received.get('question-0').has(neighbor));
  assert.ok(received.get('question-1').has(revised) && !received.get('question-1').has(old));
  assert.ok(received.get('question-2').has(neighbor));

  const prepared = current.run(['prepare', next.task]);
  assert.equal(prepared.result, 'prepared', JSON.stringify(prepared.gaps));
  const adopted = prepared.changes.modified.find(row => row.id === page.id)?.after;
  assert.deepEqual(new Set(adopted?.claims.map(row => row.text)), new Set([revised, neighbor]));
  assert.equal(prior.git('rev-parse', 'HEAD'), previousHead);
  const currentHead = await adopt({ ...current, git: prior.git }, next.task, prepared);
  assert.notEqual(currentHead, previousHead);

  for (const [sandbox, S] of [[current, source], [prior, earlierSource]]) {
    renameSync(sandbox.w, join(sandbox.root, 'closed-workspace'));
    renameSync(S.root, join(sandbox.root, 'closed-source'));
  }
  const adoptedRead = readK(currentHead);
  assert.ok(adoptedRead?.content.includes(revised) && !adoptedRead.content.includes(old));
  const revisedBasis = adoptedRead.evidence.find(row => row.supports === revised && row.ref.startsWith(currentHead + '/evidence.'));
  assert.ok(revisedBasis?.locator && revisedBasis.ref.split('/').at(-1) !== oldBasis.ref.split('/').at(-1));
  const proof = launch(products.base, join(products.access, 'kb-access.cmd'), [], JSON.stringify({
    v: 1, op: 'evidence', target: knowledge.id, requestId: 'proof', snapshot: currentHead, ref: revisedBasis.ref,
  }));
  assert.equal(proof.code, 0, JSON.stringify(proof.body));
  assert.ok(proof.body.items.some(row => row.content.includes(newOriginal.version)));
  assert.ok(readK(currentHead, counterexample)?.content.includes(revised));
  assert.ok(readK(currentHead, control)?.content.includes(neighbor));
  assert.ok(readK(previousHead)?.content.includes(old));
});
