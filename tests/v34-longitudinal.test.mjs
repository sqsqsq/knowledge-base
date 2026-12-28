import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { author, json, launch, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';
import { resubmitPickup, submitPickup } from './fixtures/v34/routing.mjs';

const handbook = new URL('./fixtures/v34/handbook.md', import.meta.url);
const routing = new URL('./fixtures/v34/routing.mjs', import.meta.url);
const sourceLines = readFileSync(routing, 'utf8').split(/\r?\n/);
const sourceId = 'pickup';
const goal = '办理设备领取时，申请会转到哪里？';
const ordinary = '设备领取申请正式办理且未逾期时，自取且柜可用的申请转到自助柜。';
const exception = '设备领取申请正式办理且未逾期时，自取与柜可用任一不满足的申请转到人工窗口。';

function collectFeedback(run, task, check, subject) {
  assert.equal(check?.v, 'kb.use-check/1');
  const items = new Map(check.items?.map(row => [row.id, row]));
  for (const action of check.next ?? []) {
    for (const location of action.locate ?? []) {
      if (items.has(location.id)) continue;
      const page = run(['try-read', task, '--check', '--section', location.section, '--cursor', location.cursor,
        '--request-file', '-'], { at: check.at, subject });
      assert.equal(page.review.section, location.section);
      const item = Object.fromEntries(page.review.records.map(({ key, value }) => [key, value]));
      assert.equal(item.id, location.id, 'the advertised location must resolve to the same item');
      items.set(item.id, item);
    }
  }
  return [...items.values()];
}

function spans(position, text) {
  if (position?.source !== sourceId || position.path !== 'routing.mjs' || !position.lines) return false;
  const [first, last] = position.lines.split('-').map(Number);
  return sourceLines.slice(first - 1, last ?? first).some(line => line.includes(text));
}

function naturalCheck(rows, focus, neighbor) {
  const natural = rows.find(row => row.kind === 'readback' && row.after?.route === 'natural');
  assert.equal(natural?.after.level, 'content', JSON.stringify(natural));
  assert.ok(natural.after.view);
  const texts = neighbor && !natural.after.clipped ? [focus, neighbor] : [focus];
  for (const text of texts) {
    const fragment = natural.after.fragments.find(fragment => fragment.text === text);
    assert.ok(fragment?.member && natural.refs.includes(fragment.member), JSON.stringify(natural));
  }
  return natural;
}

function actualClauses(result, revision) {
  const clauses = [...result.findings.flatMap(row => row.rule?.text ? [row.rule] : []),
    ...result.materials.flatMap(row => row.record?.claims ?? [])];
  return new Set(clauses.filter(clause => clause.evidence?.some(ref => ref.startsWith(revision + '/')))
    .map(clause => clause.text));
}

test('v3.4 installed products expose an omitted route and deliver the corrected knowledge', async t => {
  // These calls run only in the verifier. The workspace receives the fixed source files to read.
  for (const [selfPickup, cabinetAvailable, destination] of [
    [true, true, '自助柜'], [true, false, '人工窗口'], [false, true, '人工窗口'],
  ]) {
    const request = { selfPickup, preview: false };
    assert.equal(submitPickup(request, { cabinetAvailable }), '已受理');
    assert.equal(request.destination, destination);
  }
  const preview = { selfPickup: true, preview: true };
  assert.equal(submitPickup(preview, { cabinetAvailable: true }), '已受理');
  assert.equal(preview.destination, undefined);
  assert.equal(resubmitPickup(preview, { cabinetAvailable: true }), '已受理');
  assert.equal(preview.destination, '自助柜');
  const overdue = { selfPickup: true, overdue: true };
  assert.throws(() => resubmitPickup(overdue, { cabinetAvailable: true }), /逾期/u);
  assert.equal(overdue.destination, undefined);

  const products = unpackProducts(t);
  const sandbox = products.sandbox('equipment');
  const { run, w, k } = sandbox;
  sandbox.init([sandbox.source(sourceId, { 'handbook.md': handbook, 'routing.mjs': routing })]);
  assert.equal(json(join(w, 'kit/version.json')).source.fingerprint,
    json(join(products.access, 'release.json')).source.fingerprint);
  const officialRequest = { v: 1, op: 'context', target: sandbox.label, requestId: 'official', question: goal };
  const official = () => run(['ask', '--request-file', '-'], officialRequest);
  const emptyK = sandbox.git('rev-parse', 'HEAD');
  assert.equal(official().status, 'no_match');

  const built = run(['build', '--source', sourceId, '--goal-file', '-'], goal);
  const { task } = built;
  const item = built.next?.item;
  assert.ok(task && item, JSON.stringify(built));
  assert.equal(built.useCheck?.subject, 'baseline');
  const read = (path, lines) => run(['read', task, '--item', item, '--source', sourceId, '--path', path,
    ...(lines ? ['--lines', lines] : [])]);
  const guide = read('handbook.md');
  assert.ok(guide.evidence && guide.content.includes(ordinary));

  const { form, write, review, trial } = author(run, task);
  const first = write(form('first-description', [
    ['pickup', 'object', { item, name: '设备领取', type: 'Capability', anchor: '设备领取', basis: guide.evidence }],
    ['cabinet', 'claim', { item, target: '@pickup', kind: 'observation', text: ordinary, basis: guide.evidence }],
  ]));
  const target = first.items.find(row => row.id === 'pickup' && row.status === 'saved')?.ref;
  const formalId = first.changes.added.find(change => change.after.name === '设备领取')?.id;
  assert.ok(target && formalId);
  assert.equal(first.items.find(row => row.id === 'cabinet')?.status, 'saved');
  assert.equal(first.useCheck?.subject, 'candidate');
  assert.equal(review().trial.answered, false);
  const question = { id: 'original', question: goal, role: '提问者', purpose: 'impact' };
  const firstRead = trial({ op: 'ask', requestId: 'first-reading', questions: [question] });
  assert.deepEqual(actualClauses(firstRead.results[0], firstRead.revision), new Set([ordinary]));
  assert.equal(official().status, 'no_match');

  const feedback = collectFeedback(run, task, first.useCheck);
  const firstNatural = naturalCheck(feedback, ordinary);
  assert.ok(!firstNatural.after.fragments.some(fragment => fragment.text === exception));
  const markers = ['request.selfPickup && choices.cabinetAvailable',
    "request.destination = '自助柜'", "request.destination = '人工窗口'"];
  const distinction = feedback.find(row => row.kind === 'source' && markers.every(marker =>
    row.probe?.sites.some(site => spans(site, marker) &&
      markers.filter(other => spans(site, other)).length === 1)));
  assert.ok(distinction?.probe.distinction, JSON.stringify(feedback));
  assert.ok(!distinction.probe.sites.some(site => spans(site, 'function readStatus()')),
    'an unrelated query returning the same constant must stay out of this comparison');
  const sites = distinction.probe.sites.filter(site => site.path === 'routing.mjs' && site.lines);
  const lines = sites.flatMap(site => site.lines.split('-').map(Number));
  const original = read('routing.mjs', `${Math.min(...lines)}-${Math.max(...lines)}`);
  assert.ok(original.evidence && original.content.includes("request.destination = '人工窗口'"));
  assert.ok(sites.every(site => site.version === original.version), JSON.stringify(sites));

  const fixed = write(form('add-window', [
    ['window', 'claim', { item, target, kind: 'implementation', text: exception, basis: original.evidence }],
  ]));
  assert.equal(fixed.items.find(row => row.id === 'window')?.status, 'saved');
  naturalCheck(collectFeedback(run, task, fixed.useCheck), exception, ordinary);

  const neighbors = [
    ['available', '自取且柜可用', ordinary],
    ['cabinet-unavailable', '自取但柜不可用', exception],
    ['no-self-pickup', '不自取但柜可用', exception],
  ];
  const questions = [question, ...neighbors.map(([id, condition]) => ({ ...question, id,
    question: `设备领取申请正式办理且未逾期，${condition}时会转到哪里？` }))];
  const after = trial({ op: 'ask', requestId: 'reading-after-repair', questions });
  assert.notEqual(after.revision, firstRead.revision);
  const originalAfter = after.results.find(row => row.questionId === question.id);
  assert.ok(originalAfter);
  assert.deepEqual(actualClauses(originalAfter, after.revision), new Set([ordinary, exception]));
  for (const [id, , expected] of neighbors) {
    const result = after.results.find(row => row.questionId === id);
    assert.ok(result);
    assert.ok(actualClauses(result, after.revision).has(expected), JSON.stringify(result));
  }

  await t.test('ordinary source reading keeps the two callers distinct', () => {
    const previewGuard = "if (preview) return '已受理'";
    const throughGuard = sourceLines.findIndex(line => line.includes(previewGuard)) + 1;
    const callers = read('routing.mjs', `1-${throughGuard}`);
    assert.ok(callers.content.includes('return routePickup(request, choices, request.preview)'));
    const fixedCall = callers.current?.probes?.map(row => row.probe).find(probe =>
      probe.sites.some(site => spans(site, 'return routePickup(request, choices, false)')) &&
      probe.sites.some(site => spans(site, previewGuard)));
    assert.match(fixedCall?.distinction ?? '', /\bfalse\b|假/u, JSON.stringify(callers.current));
    assert.ok(!fixedCall.sites.some(site => spans(site, 'return routePickup(request, choices, request.preview)')),
      'the ordinary caller passes a request value and must not inherit the other caller’s fixed value');
  });

  const prepared = run(['prepare', task]);
  assert.equal(prepared.result, 'prepared');
  assert.ok(prepared.preparation.eligible.includes(formalId));
  assert.ok(!prepared.preparation.held.includes(formalId));
  const preparedPage = prepared.changes.added.find(change => change.id === formalId)?.after;
  assert.deepEqual(new Set(preparedPage?.claims.map(claim => claim.text)), new Set([ordinary, exception]));
  const preparedSource = prepared.changes.added.find(({ after }) =>
    after.type === 'Evidence' && after.version === original.version && after.digest === original.digest)?.after;
  assert.ok(preparedSource?.location);
  assert.equal(prepared.useCheck?.subject, 'prepared');
  naturalCheck(collectFeedback(run, task, prepared.useCheck, { kind: 'prepared', key: prepared.key }),
    exception, ordinary);
  assert.equal(sandbox.git('rev-parse', 'HEAD'), emptyK);
  const adopted = await mergePatch(sandbox, task, prepared);
  assert.notEqual(adopted, emptyK);
  const actualK = official();
  assert.equal(actualK.snapshot, adopted);
  const officialPage = actualK.items.find(row => row.object === formalId);
  assert.ok(officialPage?.content.includes(ordinary) && officialPage.content.includes(exception), JSON.stringify(actualK));
  assert.ok(officialPage.evidence.some(ref => ref.ref === adopted + '/' + preparedSource.id &&
    ref.locator === preparedSource.location && ref.supports === exception), JSON.stringify(officialPage.evidence));

  const access = products.access;
  writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({ format: 1,
    targets: [{ id: sandbox.label, root: k, ref: 'refs/heads/main' }] }));
  const receive = snapshot => launch(products.base, join(access, 'kb-access.cmd'), [],
    JSON.stringify({ ...officialRequest, snapshot }));
  const recipient = receive(adopted);
  assert.equal(recipient.code, 0);
  assert.equal(recipient.body.snapshot, adopted);
  assert.deepEqual(recipient.body.items, actualK.items);
  const old = receive(emptyK);
  assert.equal(old.code, 0);
  assert.equal(old.body.status, 'no_match');
  assert.equal(old.body.snapshot, emptyK);
  assert.deepEqual(old.body.items, []);
});
