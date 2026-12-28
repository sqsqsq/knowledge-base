import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { author, integrationVersion, json, launch, load, unpackProducts } from './fixtures/v32/workspace.mjs';
import { enrollmentGoal, enrollmentQuestion, enrollmentSource, inputsForObservation, openingInputControls, sourceFiles }
  from './fixtures/v33/enrollment.mjs';
import { application, binding, decideEvent, decideUse, openEvent, openRule, openScope, openUse, priorEnrollment, transcriptFile,
  transcriptSource }
  from './fixtures/v33/formal-enrollment.mjs';
import { compareLegacyReturn } from './fixtures/v33/legacy-consumer.mjs';

function storedTrialKinds(sandbox, task) {
  const db = new DatabaseSync(join(sandbox.w, '.kb', 'tasks.sqlite'), { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'trial_records'").get()) return {};
    return Object.fromEntries(db.prepare('SELECT kind, count(*) AS count FROM trial_records WHERE task = ? GROUP BY kind')
      .all(task).map(({ kind, count }) => [kind, count]));
  } finally {
    db.close();
  }
}

function receiptForUse(reply, subject) {
  const summary = reply.useCheck;
  assert.ok(summary, `Missing use check on ${reply.result}: ${JSON.stringify(reply).slice(0, 3000)}`);
  assert.equal(summary.v, 'kb.use-check/1');
  assert.equal(summary.subject, subject, JSON.stringify(summary));
  assert.match(summary.at, /^[a-f0-9]{64}$/);
  return summary;
}

function checkPage(run, task, selection) {
  const rows = [];
  let cursor;
  do {
    const body = run(['try-read', task, '--check', '--section', '/items', '--page-size', '30',
      ...(cursor ? ['--cursor', cursor] : []), ...(selection ? ['--request-file', '-'] : [])], selection);
    assert.equal(body.result, 'ok', JSON.stringify(body));
    const page = body.review;
    assert.equal(page.section, '/items', JSON.stringify(body));
    rows.push(...page.records.map(record => record.value));
    const next = page.nextCursor;
    assert.notEqual(page.more && next, cursor, 'read-only continuation must advance');
    assert.ok(!page.more || next, JSON.stringify(page));
    cursor = next;
  } while (cursor);
  return rows;
}

function normalFindings(reply) {
  return reply.results[0].findings.flatMap(item => item.judgment?.findings ?? []);
}

function finishChecks(run, task, first, label) {
  let summary = first;
  const seen = new Set();
  while (summary.nextCursor) {
    assert.ok(!seen.has(summary.nextCursor), 'the same computation page must not be issued again');
    seen.add(summary.nextCursor);
    const next = run(['try-read', task, '--check', '--request-file', '-'], {
      requestId: `${label}-${seen.size}`, at: summary.at, cursor: summary.nextCursor,
    });
    const page = receiptForUse(next, first.subject);
    if (Number.isInteger(summary.counts?.remaining) && Number.isInteger(page.counts?.remaining)) {
      assert.ok(page.counts.remaining < summary.counts.remaining || page.counts.compared > summary.counts.compared,
        `no progress in ${label}: ${JSON.stringify({ before: summary.counts, after: page.counts })}`);
    }
    summary = page;
  }
  return { summary, rows: checkPage(run, task), continuations: seen.size };
}

function assertDrained(batch) {
  assert.ok(batch.continuations > 0, 'the 40-source register exceeds one authorized batch');
  assert.equal(batch.summary.counts.remaining, 0, JSON.stringify(batch.summary));
  assert.equal(batch.summary.nextCursor, undefined);
  assert.ok(!batch.rows.some(row => row?.summary?.includes('本批未处理完')),
    'a deferred marker must not remain after all occurrences have been consumed');
}

function bindSources(sandbox, kind = 'git') {
  const code = sandbox.source('code', Object.fromEntries(sourceFiles.filter(name => !name.includes('/')).map(name =>
    [name, new URL(name, enrollmentSource)])), kind);
  const deployments = ['standard', 'partner'].map(installation =>
    sandbox.source(installation, { 'settings.json': new URL(`${installation}/settings.json`, enrollmentSource) }, kind));
  return [code, ...deployments];
}

function rejectsChangedSource(products) {
  const sandbox = products.sandbox('changed-source-version');
  const sources = bindSources(sandbox, 'directory');
  sandbox.init(sources);
  const { run } = sandbox;
  const start = run(['build', '--source', 'code', '--source', 'standard', '--source', 'partner', '--goal-file', '-'], enrollmentGoal);
  const first = receiptForUse(start, 'baseline');
  const task = start.task;
  const item = start.items.find(row => row.investigation?.path === 'registry.mjs')?.item ?? start.next?.item;
  assert.ok(item);
  const read = ['read', task, '--item', item, '--source', 'code', '--path', 'registry.mjs', '--lines', '15-15'];
  const original = run(read);
  const alternate = run([...read.slice(0, -1), '25-25']);
  assert.ok([original, alternate].every(row => row.evidence && row.content.includes('PENDING')));
  const current = run(['review', task, '--summary']);
  assert.equal(receiptForUse(current, 'baseline').at, first.at);
  const request = ['try-read', task, '--check', '--request-file', '-'];
  const body = { requestId: 'source-version-replay', at: first.at, sources: [original.evidence, alternate.evidence] };
  const receipt = receiptForUse(run(request, body), 'baseline');
  assert.ok(receipt.items?.some(row => row.position?.version === original.version));
  assert.equal(receiptForUse(run(request, body), 'baseline').at, receipt.at);
  const detail = ['try-read', task, '--check', '--section', '/items'];
  const currentDetail = run(detail).review.records.map(row => row.value);
  const observations = currentDetail.filter(row => row.kind === 'source' && row.support === 'literal' &&
    [original, alternate].some(proof => row.position?.path === proof.path && row.position.lines === proof.lines &&
      row.position.version === proof.version && row.position.digest === proof.digest));
  assert.deepEqual(observations.map(row => row.position.lines).sort(), ['15-15', '25-25']);
  assert.ok(observations.every(row => row.refs.length));
  const pagedDetail = [...detail, '--page-size', '1'];
  const firstPage = run(pagedDetail);
  assert.ok(firstPage.review.nextCursor);
  assert.equal(run([...pagedDetail, '--cursor', firstPage.review.nextCursor]).result, 'ok');
  const savedKinds = storedTrialKinds(sandbox, task);

  // The original two lines stay identical. Only the approved directory member's version changes.
  appendFileSync(join(sources[0].root, 'registry.mjs'), '\n// Next revision of this public fixture.\n', 'utf8');
  assert.equal(run(read, undefined, 4).result, 'stale_input');

  const invoke = (args, input) => launch(sandbox.root, join(sandbox.w, 'kb.cmd'), [...args, '--json'],
    input === undefined ? undefined : JSON.stringify(input));
  const responses = [
    ['detail', invoke(detail)],
    ['old detail cursor', invoke([...pagedDetail, '--cursor', firstPage.review.nextCursor])],
    ['default check', invoke(['try-read', task, '--check'])],
    ['saved request replay', invoke(request, body)],
  ];
  const summary = invoke(['review', task, '--summary']);
  const staleFacts = [original.version, first.at, receipt.at, ...observations.flatMap(row => [row.id, ...row.refs])];
  const leaked = responses.flatMap(([name, result]) => staleFacts.some(fact => JSON.stringify(result.body).includes(fact)) ? [name] : []);
  if (staleFacts.some(fact => JSON.stringify(summary.body.useCheck ?? {}).includes(fact))) leaked.push('review');
  assert.deepEqual(leaked, [], JSON.stringify(responses.map(([name, response]) => [name, response.code, response.body.result])));
  for (const [name, result] of responses) {
    assert.equal(result.code, 4, name);
    assert.equal(result.body.result, 'stale_input', name);
  }
  assert.equal(summary.code, 0);
  assert.equal(summary.body.result, current.result);
  assert.equal(summary.body.useCheck?.coverage, 'wrong_version', JSON.stringify(summary.body.useCheck));
  assert.equal(summary.body.useCheck?.nextCursor, undefined);
  assert.deepEqual(storedTrialKinds(sandbox, task), savedKinds, 'a changed source cannot advance or replace the saved receipt');
}

async function rejectsChangedSourceFromAnEarlierPage(products) {
  const sandbox = products.sandbox('changed-source-after-equivalent-check');
  const sources = bindSources(sandbox, 'directory');
  sandbox.init(sources);
  const { run } = sandbox;
  const start = run(['build', '--source', 'code', '--source', 'standard', '--source', 'partner', '--goal-file', '-'], enrollmentGoal);
  const { task } = start;
  const ready = receiptForUse(start, 'baseline');
  const read = (source, path, line) => run(['read', task, '--item', start.next.item,
    '--source', source, '--path', path, '--lines', `${line}-${line}`]);
  const selected = Array.from({ length: 9 }, (_, index) => read('code', 'registry.mjs', index + 1));
  const partner = read('partner', 'settings.json', 2);
  assert.match(partner.content, /"grayPartner": true/);
  const requested = [...selected, partner].map(row => row.evidence);
  assert.equal(new Set(requested).size, 10);
  const first = receiptForUse(run(['try-read', task, '--check', '--request-file', '-'], {
    requestId: 'select-originals-past-the-read-budget', at: ready.at, sources: requested,
  }), 'baseline');
  assert.ok(first.nextCursor);
  const fromPartner = row => row.kind === 'source' && row.support === 'literal' && row.position?.source === 'partner' &&
    row.position.path === partner.path && row.position.lines === partner.lines && row.position.digest === partner.digest;
  assert.ok(!checkPage(run, task).some(fromPartner), 'the changed file must first be observed on a later computation page');
  const completed = finishChecks(run, task, first, 'reach-later-source');
  assert.equal(completed.summary.counts.remaining, 0);
  const later = completed.rows.find(fromPartner);
  assert.equal(later?.position.version, partner.version);
  assert.ok(later.refs.length);

  const request = ['try-read', task, '--check', '--request-file', '-'];
  const body = { requestId: 'same-input-new-request', at: completed.summary.at };
  const repeated = receiptForUse(run(request, body), 'baseline');
  assert.equal(repeated.at, completed.summary.at, 'a new request ID leaves the effective check input unchanged');
  assert.ok(checkPage(run, task).some(row => row.id === later.id && row.position.version === later.position.version));
  const before = run(['review', task, '--summary']);
  const stored = storedTrialKinds(sandbox, task);

  const { assemble } = await load(sandbox.w, 'api/workspace');
  const configured = json(join(sandbox.w, 'kb.sources.json'));
  const sdk = assemble(sandbox.w, { version: integrationVersion, source: ({ id }) =>
    id === 'partner' ? undefined : configured.sources.find(row => row.id === id) });
  assert.throws(() => sdk(['try-read', task, '--check', '--section', '/items']), { result: 'out_of_scope' });
  assert.throws(() => sdk(request, body), { result: 'out_of_scope' });
  assert.deepEqual(storedTrialKinds(sandbox, task), stored);

  // Keep the settings valid. Only the later member's exact bytes change.
  appendFileSync(join(sources.find(source => source.id === 'partner').root, 'settings.json'), '\n ', 'utf8');
  const invoke = (args, input) => launch(sandbox.root, join(sandbox.w, 'kb.cmd'), [...args, '--json'],
    input === undefined ? undefined : JSON.stringify(input));
  const detail = invoke(['try-read', task, '--check', '--section', '/items']);
  const replay = invoke(request, body);
  const summary = invoke(['review', task, '--summary']);
  const staleTokens = [later.id, later.position.version, repeated.at];
  const exposed = [['detail', detail.body], ['replay', replay.body], ['summary', summary.body.useCheck ?? {}]]
    .filter(([, response]) => staleTokens.some(token => JSON.stringify(response).includes(token))).map(([name]) => name);
  assert.deepEqual(exposed, [], 'the repeated check must still validate the retained later-page source');
  for (const response of [detail, replay]) {
    assert.equal(response.code, 4);
    assert.equal(response.body.result, 'stale_input');
  }
  assert.equal(summary.code, 0);
  assert.equal(summary.body.result, before.result);
  assert.equal(summary.body.useCheck?.coverage, 'wrong_version');
  assert.deepEqual(storedTrialKinds(sandbox, task), stored);
}

async function automaticCandidate(products) {
  const sandbox = products.sandbox('automatic-candidate');
  sandbox.init(bindSources(sandbox));
  const { run } = sandbox;
  const start = run(['build', '--source', 'code', '--source', 'standard', '--source', 'partner', '--goal-file', '-'], enrollmentGoal);
  const { task } = start;
  const item = start.items.find(row => row.investigation?.path === 'portal.mjs')?.item ?? start.next?.item;
  assert.ok(task && item, JSON.stringify(start));
  const read = lines => run(['read', task, '--item', item, '--source', 'code', '--path', 'portal.mjs', '--lines', lines]);
  const direct = read('7-9');
  assert.ok(direct.evidence && direct.content.includes("'cards', 'bind'"));
  const { form, review, trial } = author(run, task);
  const intent = (id, op, fields) => [id, op, { item, ...fields }];
  const claim = '仅保存绑卡时，调用 cards 的 bind 并返回调用结果。';
  const saveIntents = [
    intent('binding', 'object', { name: '绑卡', type: 'Capability', anchor: "'cards', 'bind'", basis: direct.evidence }),
    intent('save', 'object', { name: '仅保存绑定', type: 'Scenario', anchor: 'save(link)', basis: direct.evidence }),
    intent('save-usage', 'link', { target: '@save', relation: 'uses', to: '@binding', basis: direct.evidence }),
    intent('save-claim', 'claim', { target: '@binding', kind: 'implementation', scope: '仅保存绑定', text: claim, basis: direct.evidence }),
  ];
  const args = ['write', task, '--request-file', '-'];
  const input = form('only-save', saveIntents);
  const before = storedTrialKinds(sandbox, task);
  run(args, form('preview-only', saveIntents, { mode: 'preview' }));
  assert.deepEqual(storedTrialKinds(sandbox, task), before);
  const first = run([...args, '--summary'], input);
  assert.equal(first.items?.find(row => row.id === 'save-claim')?.status, 'saved', JSON.stringify(first));
  const initial = receiptForUse(first, 'candidate');
  assert.ok(Buffer.byteLength(JSON.stringify(initial)) <= 32_768, 'automatic feedback must stay usable in a short receipt');
  assert.ok(initial.items?.some(row => row.kind === 'readback') && initial.items.some(row => row.kind === 'source'),
    JSON.stringify(initial));
  const firstKinds = storedTrialKinds(sandbox, task);
  assert.ok(firstKinds.check > (before.check ?? 0));
  assert.equal(firstKinds.question, undefined);
  assert.equal(firstKinds.answer, undefined);
  const readOnly = review();
  assert.equal(readOnly.trial.answered, false);
  assert.equal(readOnly.useCheck?.at, initial.at);
  const firstItems = checkPage(run, task);
  assert.ok(firstItems.some(row => row.kind === 'readback' && row.after?.route === 'natural' &&
    row.refs.length && row.after.fragments?.some(fragment => fragment.text === claim)), JSON.stringify(firstItems));
  const comparison = firstItems.find(row => row.kind === 'source' && ['15-15', '25-25'].every(lines =>
    row.probe?.sites.some(site => site.path === 'registry.mjs' && site.lines === lines)));
  assert.ok(comparison, JSON.stringify(firstItems).slice(0, 5000));
  const action = initial.next?.find(step => step.items.includes(comparison.id));
  assert.ok(action, JSON.stringify(initial).slice(0, 5000));
  const locator = action.locate?.find(site => site.id === comparison.id);
  const material = locator ? Object.fromEntries(run(['try-read', task, '--check', '--section', locator.section,
    '--cursor', locator.cursor, '--request-file', '-'], { at: initial.at }).review.records.map(record => [record.key, record.value])) :
    initial.items.find(row => row.id === comparison.id);
  assert.equal(material?.id, comparison.id);
  const automaticOriginals = material.after.excerpts.map(excerpt => excerpt.original).join('\n');
  assert.match(automaticOriginals, /state\.(?:outbox\.push\(|cases\[.+\]\s*=\s*'PENDING')/);
  assert.match(automaticOriginals, /state\.forwarded\.push\(/);
  const alternatives = readOnly.current.alternatives.records.find(row => row.returns === 'PENDING');
  assert.equal(alternatives?.actionVariants, 2, JSON.stringify(readOnly.current.alternatives));
  const nearby = new Map(alternatives.originals.filter(row => row.material.at?.path === 'registry.mjs' &&
    row.material.state === 'read').map(row => [row.material.at.lines, row.material.text]));
  assert.deepEqual([...nearby.keys()].sort(), ['15-15', '25-25']);
  assert.match(nearby.get('15-15'), /state\.outbox\.push\([\s\S]*return 'PENDING'/);
  assert.match(nearby.get('25-25'), /state\.forwarded\.push\([\s\S]*return 'PENDING'/);
  assert.deepEqual(storedTrialKinds(sandbox, task), firstKinds, 'review and detail pagination must be read-only');

  const original = trial({ op: 'ask', requestId: 'ordinary-before', questions: [enrollmentQuestion] });
  assert.match(JSON.stringify(original.results[0]), /仅保存绑定/);
  assert.ok(!normalFindings(original).some(row => row.state === 'hit' && row.rule.stage === 'enroll'));
  const askKinds = storedTrialKinds(sandbox, task);
  const repeated = run([...args, '--summary'], input);
  assert.equal(repeated.revision, first.revision);
  assert.equal(receiptForUse(repeated, 'candidate').at, initial.at);
  assert.deepEqual(storedTrialKinds(sandbox, task), askKinds, 'exact write replay must reuse the completed observation');

  const indirect = read('11-16');
  assert.ok(indirect.evidence && indirect.content.includes('linkId: saved.id'));
  const bindRef = first.items.find(row => row.id === 'binding')?.ref;
  assert.ok(bindRef);
  const { assemble, capabilities } = await load(sandbox.w, 'api/workspace');
  assert.equal(capabilities.useCheckV, 1);
  const sdk = assemble(sandbox.w, { version: integrationVersion });
  const second = sdk([...args, '--summary'], form('add-open-use', [
    intent('open', 'object', { name: '随后开通', type: 'Scenario', anchor: 'open(link, caseId, channel)', basis: indirect.evidence }),
    intent('open-usage', 'link', { target: '@open', relation: 'uses', to: bindRef, basis: indirect.evidence }),
    intent('open-claim', 'claim', { target: '@open', kind: 'implementation', scope: '当前门户组合入口',
      text: '随后开通入口调用绑卡并将保存结果的标识传给开通申请。', basis: indirect.evidence }),
  ]));
  assert.equal(second.items?.find(row => row.id === 'open-usage')?.status, 'saved', JSON.stringify(second));
  const revised = receiptForUse(second, 'candidate');
  assert.notEqual(revised.at, initial.at);
  assert.ok(revised.items?.some(row => row.kind === 'readback' && row.refs.length), JSON.stringify(revised));
  const current = trial({ op: 'ask', requestId: 'ordinary-after', questions: [enrollmentQuestion] });
  assert.notEqual(current.revision, original.revision);
  assert.match(JSON.stringify(current.results[0]), /仅保存绑定/);
  assert.match(JSON.stringify(current.results[0]), /随后开通/);
  assert.equal(review().trial.answered, false);
}

function separatedReader(products) {
  const release = json(join(products.access, 'release.json'));
  assert.equal(release.useCheckV, undefined);
  assert.equal(release.commands, undefined);
  const command = `"${join(products.access, 'kb-access.cmd')}" try-read --check --json`;
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `"${command}"`], {
    cwd: products.access, env: { ...process.env, KB_NODE_EXE: process.execPath },
    encoding: 'utf8', windowsVerbatimArguments: true, timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal(result.stdout, '');
}

function askObservations(trial, observations, label, getInputs = inputsForObservation) {
  const results = [];
  for (let index = 0; index < observations.length; index += 4) {
    const batch = observations.slice(index, index + 4);
    const response = trial({ op: 'ask', requestId: `${label}-${index}`, questions: batch.map(row =>
      ({ ...enrollmentQuestion, id: row.id, inputs: getInputs(row) })) });
    assert.equal(response.status, 'ok', JSON.stringify(response).slice(0, 1500));
    assert.deepEqual(response.results.map(row => row.questionId), batch.map(row => row.id));
    results.push(...response.results.map(result => ({ ...result, revision: response.revision })));
  }
  return results;
}

function assertMatrix(trial, observed, label, { textConditions = false, renamed = [] } = {}) {
  const results = askObservations(trial, [...observed.opens, ...observed.decisions], label);
  for (const [index, open] of observed.opens.entries()) {
    const openings = normalFindings({ results: [results[index]] }).filter(row => row.rule.event === openEvent);
    assert.equal(openings.length, 32, `${label} ${open.id}: incomplete findings`);
    const hit = openings.filter(row => row.state === 'hit');
    if (textConditions) {
      assert.ok(openings.every(row => row.state === 'excluded'), `${label} ${open.id}: expected strict type mismatch`);
      continue;
    }
    assert.equal(hit.length, 1, `${label} ${open.id}`);
    assert.ok(hit[0].rule.use.includes(openUse), hit[0].rule.id);
    if (renamed.includes(open.id)) {
      assert.equal(hit[0].slots.result, open.result);
      assert.equal(compareLegacyReturn(open, hit[0]).status, 'missing', open.id);
    } else {
      assert.equal(compareLegacyReturn(open, hit[0]).status, 'present', open.id);
    }
  }
  for (const [index, decision] of observed.decisions.entries()) {
    const findings = results[observed.opens.length + index].findings
      .flatMap(item => (item.judgment?.findings ?? []).map(row => ({ use: item.judgment.use, ...row })))
      .filter(row => row.rule.event === decideEvent);
    const accepted = findings.filter(row => row.state === 'hit');
    assert.equal(findings.length, 16, `${label} ${decision.id}: expected eight findings in each of two uses`);
    assert.deepEqual(new Set(accepted.map(row => row.use)), new Set([openUse, decideUse]), decision.id);
    assert.equal(accepted.length, 2);
    assert.ok(accepted.every(row => compareLegacyReturn(decision, row).status === 'present'), decision.id);
  }
  return results.slice(0, observed.opens.length);
}

function replaceOpeningIntents(item, opens, evidence, references, specificEvidence, rename = false) {
  const controlRef = references.find(ref => ref.kind === 'object' && ref.name === '开通申请')?.ref;
  assert.ok(controlRef, 'use the public authoring reference for the registered control');
  const common = { item, target: controlRef, scope: openScope, event: openEvent };
  const intent = (id, op, fields) => [id, op, { item, ...fields }];
  const exitsAndRules = opens.flatMap(row => {
    const { state, 安装, 渠道, 复用资格 } = inputsForObservation(row);
    const when = [`安装 = ${安装}`, `渠道 = ${渠道}`, `复用资格 = json:${复用资格}`];
    const target = references.find(ref => ref.kind === 'rule' && ref.name === `${row.id} ${openEvent}`)?.ref;
    assert.ok(target, row.id);
    const exact = specificEvidence.get(row.id);
    assert.ok(exact, row.id);
    const exitBasis = rename ? exact : evidence;
    const effect = (rename ? 'result = ' : '返回 = ') + row.result;
    return [
      intent(`exit-${row.id}`, 'inventory', { ...common, entry: 'exit', state, when, effect, basis: exitBasis }),
      intent(row.id, 'replace', { target, exit: `@exit-${row.id}`, state, when, effect, stage: 'enroll',
        'stage-basis': exitBasis, basis: exact }),
    ];
  });
  return [
    intent('axes', 'inventory', { ...common, entry: 'action',
      axis: ['安装 = standard, partner', '渠道 = ordinary, gray', '复用资格 = json:false, json:true'], basis: evidence }),
    intent('states', 'inventory', { ...common, entry: 'state', values: 'NONE, PENDING, OPEN, REJECTED', basis: evidence }),
    ...exitsAndRules,
  ];
}

async function openingMatrix(products, t) {
  const sandbox = products.sandbox('historical-matrix');
  const prior = await priorEnrollment(sandbox, true);
  sandbox.init([prior.source]);
  const { assemble } = await load(sandbox.w, 'api/workspace');
  const build = ['build', '--source', transcriptSource, '--goal-file', '-'];

  const noBinding = sandbox.run(build, enrollmentGoal);
  const readLine = ['read', noBinding.task, '--item', noBinding.next.item, '--source', transcriptSource,
    '--path', transcriptFile, '--lines', '11-11'];
  const original = sandbox.run(readLine);
  assert.equal(JSON.parse(original.content).复用资格, false);
  const ordinary = receiptForUse(sandbox.run(['try-read', noBinding.task, '--check']), 'baseline');
  const noAuthority = receiptForUse(sandbox.run(['try-read', noBinding.task, '--check', '--request-file', '-'], {
    requestId: 'raw-unregistered-positive', at: ordinary.at, sources: [original.evidence],
  }), 'baseline');
  const unboundRows = finishChecks(sandbox.run, noBinding.task, noAuthority, 'raw-only').rows;
  assert.ok(unboundRows.some(row => row.position?.lines === '11-11' && row.observation === 'incomplete'),
    JSON.stringify(unboundRows).slice(0, 5000));
  assert.ok(!unboundRows.some(row => row.input?.复用资格 === false && row.observation === 'different' && row.support === 'computed'));

  const feedbackRequests = [];
  let contractReceipts = [];
  const legacyReturnReason = 'the existing recipient reads the recorded return';
  let preparationOrigin;
  const sdk = assemble(sandbox.w, { version: integrationVersion, sourceCoverage: {
    sourceCoverageV: 1,
    authorize: () => true,
    interpret(frame) {
      if (!preparationOrigin) return [];
      const { sourceRef, point, position } = preparationOrigin;
      const anchor = frame.anchors.find(row => row.kind === 'raw' && row.source === position.source
        && row.path === position.path && row.snapshot === position.snapshot && row.evidence.includes(sourceRef));
      if (!anchor) return [];
      const line = frame.read(sourceRef);
      if (line === undefined) return [];
      const row = JSON.parse(line);
      const { state, ...when } = inputsForObservation(row);
      return [{ anchor: anchor.id, reason: legacyReturnReason,
        evidence: [sourceRef], meaning: { kind: 'rule', ...point, scope: openScope,
          state: [state], when, effect: { returns: row.result } } }];
    },
  }, useFeedback: {
    version: 'public-receipt-register',
    read({ pin, refs, cursor, pageSize }) {
      feedbackRequests.push({ task: pin.task, refs });
      const rows = [...prior.feedback(pin.task), ...contractReceipts].filter(row => !refs?.length || refs.includes(row.id));
      const start = Number(cursor ?? '0');
      const end = Math.min(start + pageSize, rows.length);
      return { items: rows.slice(start, end), coverage: end < rows.length ? 'more' : 'complete',
        ...(end < rows.length ? { nextCursor: String(end) } : {}) };
    },
  } });
  const start = sdk(build, enrollmentGoal);
  const { task } = start;
  const item = start.next?.item;
  assert.ok(task && item, JSON.stringify(start));
  const asText = value => typeof value === 'string' ? value : JSON.stringify(value);
  const run = (args, value = '') => sdk(args, asText(value));
  const { form, review, trial, write } = author(run, task);
  const baseline = receiptForUse(start, 'baseline');
  assert.ok(feedbackRequests.some(row => row.task === task), 'the baseline must use the installed register when available');
  await t.test('a ready old baseline checks 40 registered occurrences across 48 uses', () => {
    const historical = finishChecks(run, task, baseline, 'historical-use-check');
    checkOriginRows(historical.rows, prior, true);
    assertDrained(historical);
  });
  assertMatrix(trial, prior.observed, 'historical', { textConditions: true });
  assert.equal(sandbox.git('rev-parse', 'HEAD'), prior.revision);
  assert.equal(review().trial.answered, false);

  const row = prior.observed.opens[10];
  const controls = openingInputControls(row);
  const one = (label, inputs) => askObservations(trial, [{ ...row, id: `open-${label}` }], label, () => inputs);
  // Under the old KB, the raw Boolean fails the already written condition, whereas the same-looking text selects it.
  assert.equal(normalFindings({ results: one('historical-same-text', controls.sameText) }).filter(rule =>
    rule.rule.event === openEvent && rule.state === 'hit').length, 1);

  const proof = run(['read', task, '--item', item, '--source', transcriptSource, '--path', transcriptFile, '--lines', '1-32']);
  assert.ok(proof.evidence && proof.content.includes('"复用资格":false'), JSON.stringify(proof).slice(0, 1500));
  const exact = new Map(prior.observed.opens.map((row, index) => {
    const line = index + 1;
    const read = run(['read', task, '--item', item, '--source', transcriptSource, '--path', transcriptFile, '--lines', `${line}-${line}`]);
    assert.equal(JSON.parse(read.content).id, row.id);
    return [row.id, read.evidence];
  }));
  const page = run(['review', task, '--section', '/writeReferences', '--page-size', '150']);
  assert.equal(page.review.more, false, JSON.stringify(page.review).slice(0, 1000));
  const references = page.review.records.map(record => record.value);
  const first = write(form('repair-typed-conditions', replaceOpeningIntents(item, prior.observed.opens, proof.evidence, references, exact)));
  assert.equal(first.items.filter(row => /^open-/.test(row.id) && row.status === 'saved').length, 32,
    JSON.stringify(first.items.filter(row => row.status !== 'saved')).slice(0, 5500));
  const candidate = receiptForUse(first, 'candidate');
  assert.notEqual(candidate.at, baseline.at);
  await t.test('the candidate rechecks the same 48 uses and preserves the three negative registration controls', () => {
    const amended = finishChecks(run, task, candidate, 'amended-use-check');
    checkOriginRows(amended.rows, prior, false);
    assertDrained(amended);
  });
  const typedFindings = assertMatrix(trial, prior.observed, 'candidate');
  for (const [name, inputs] of Object.entries(controls).filter(([key]) => key !== 'complete')) {
    const findings = normalFindings({ results: one(`candidate-${name}`, inputs) }).filter(rule => rule.rule.event === openEvent);
    assert.equal(findings.length, 32, name);
    assert.equal(findings.filter(rule => rule.state === 'hit').length, 0, name);
    assert.equal(findings.filter(rule => rule.state === 'unknown').length, name === 'sameText' ? 0 : 2, name);
  }
  assert.equal(sandbox.git('rev-parse', 'HEAD'), prior.revision, 'repair remains a candidate');

  const currentRefs = new Map(first.items.map(row => [row.id, row.ref]));
  const replacementRefs = () => [...prior.observed.opens.map(row =>
    ({ kind: 'rule', name: `${row.id} ${openEvent}`, ref: currentRefs.get(row.id) })), ...references];
  const changeSlots = (request, opens) => {
    const reply = write(form(request, replaceOpeningIntents(item, opens, proof.evidence, replacementRefs(), exact, true)));
    for (const row of opens) {
      const entry = reply.items.find(item => item.id === row.id);
      assert.equal(entry?.status, 'saved', JSON.stringify(entry));
      currentRefs.set(row.id, entry.ref);
    }
    return receiptForUse(reply, 'candidate');
  };
  const single = changeSlots('rename-just-one-result', [row]);
  const singleDetails = checkPage(run, task);
  const oneRenamed = askObservations(trial, [row, prior.observed.opens[14]], 'one-rename');
  assert.deepEqual(oneRenamed.map((result, index) => compareLegacyReturn(
    [row, prior.observed.opens[14]][index], normalFindings({ results: [result] }).find(finding =>
      finding.state === 'hit' && finding.rule.event === openEvent)).status), ['missing', 'present']);
  await t.test('one removed slot is a structural difference without claiming an unregistered consumer failed', () => {
    assert.ok(singleDetails.some(item => item.after?.removed?.includes('returns') && item.after.added?.includes('result')),
      'a sole lost slot remains a structural difference when the rest of the page still returns values');
    assert.ok(!singleDetails.some(item => item.kind === 'contract' && item.basis === 'replay' && item.observation === 'missing'),
      'a structural observation alone cannot prove a recipient failed');
  });

  const readContract = (row, result, slot = 'returns') => {
    const finding = normalFindings({ results: [result] }).find(finding => finding.state === 'hit' && finding.rule.event === openEvent);
    assert.ok(finding && Object.hasOwn(finding.slots, slot));
    const contents = { question: row.id, result, slot };
    const input = inputsForObservation(row);
    return { id: `consumer-${slot}-${row.id}`, version: result.revision,
      location: `slots.${slot}`, coverage: 'complete',
      receipt: createHash('sha256').update(JSON.stringify(contents)).digest('hex'), input,
      question: { ...enrollmentQuestion, id: row.id, inputs: input },
      point: { controls: application, use: openUse, event: openEvent, stage: 'enroll' },
      projection: { slot, state: 'present', value: finding.slots[slot] } };
  };
  contractReceipts = typedFindings.map((finding, index) => readContract(prior.observed.opens[index], finding));
  await t.test('a registered unchanged consumer loses only the field renamed in one branch', () => {
    const withOneRegistered = run(['try-read', task, '--check', '--request-file', '-'], {
      requestId: 'one-slot-with-consumer', at: single.at, uses: [contractReceipts[10].id, contractReceipts[14].id],
    });
    const oneCompared = finishChecks(run, task, receiptForUse(withOneRegistered, 'candidate'), 'one-with-consumer').rows;
    assert.deepEqual(contractLosses(oneCompared).map(item => item.input), [controls.complete]);
  });

  const remaining = prior.observed.opens.filter(other => other !== row);
  const latest = changeSlots('rename-other-results', remaining);
  const allRenamed = assertMatrix(trial, prior.observed, 'all-renamed', { renamed: prior.observed.opens.map(row => row.id) });
  await t.test('all 32 original reads differ while a registered migrated reader keeps its custom slot', () => {
    const withAllRegistered = finishChecks(run, task, latest, 'all-with-consumer');
    const lost = contractLosses(withAllRegistered.rows);
    // A different recipient has verified its migration to the custom slot on the same current view.
    const migrated = readContract(row, allRenamed[10], 'result');
    contractReceipts = [...contractReceipts, migrated];
    const afterMigration = run(['try-read', task, '--check', '--request-file', '-'], {
      requestId: 'migrated-reader', at: withAllRegistered.summary.at, uses: [migrated.id],
    });
    const migratedItems = finishChecks(run, task, receiptForUse(afterMigration, 'candidate'), 'migrated-consumer').rows;
    assert.equal(lost.length, 32);
    assert.equal(new Set(lost.map(item => JSON.stringify(item.input))).size, 32);
    assert.ok(migratedItems.some(item => item.basis === 'replay' && item.kind === 'contract' && item.observation === 'present'
      && item.after?.slot === 'result' && item.after.value === row.result));
  });

  await t.test('the saved preparation checks its own combination and retains the held rule from K', () => {
    const bindingRef = references.find(ref => ref.kind === 'object' && ref.name === '绑卡')?.ref;
    assert.ok(bindingRef);
    const unrelated = write(form('preserve-independent-change', [['scope-note', 'claim',
      { item, target: bindingRef, kind: 'observation', scope: '只登记合成记录',
        text: '这批联验记录分别保留绑定号与申请号。', basis: proof.evidence }]]));
    assert.equal(unrelated.items?.[0].status, 'saved', JSON.stringify(unrelated));
    preparationOrigin = prior.feedback(task).find(entry => entry.id === `${row.id}:${openUse}`)?.origin;
    assert.ok(preparationOrigin, 'open-11 must have an authorized source registration');
    assert.equal(preparationOrigin.position.lines, '11-11');
    assert.equal(preparationOrigin.sourceRef, exact.get(row.id), 'open-11 must use the authorized single-line read');
    const legacyConsumer = contractReceipts.find(receipt => receipt.id === `consumer-returns-${row.id}`);
    assert.deepEqual(preparationOrigin.point, legacyConsumer?.point);
    const sourceReview = run(['review', task, '--section', '/sourceCoverage/items']);
    assert.equal(sourceReview.review.more, false, 'the one-file coverage fixture must fit on this review page');
    const returnCheck = sourceReview.review.records.map(entry => entry.value)
      .find(entry => entry.assertion.reason === legacyReturnReason);
    assert.ok(returnCheck, 'coverage must register the exact open-11 read before preparation');
    const { state, ...when } = legacyConsumer.input;
    assert.deepEqual(returnCheck.assertion.evidence, [preparationOrigin.sourceRef]);
    assert.deepEqual(returnCheck.assertion.meaning, {
      kind: 'rule', ...legacyConsumer.point, scope: openScope, state: [state], when, effect: { returns: legacyConsumer.projection.value },
    });
    assert.deepEqual(returnCheck.candidate?.differences, ['effect.returns'], JSON.stringify(returnCheck));
    const prepared = run(['prepare', task]);
    assert.equal(prepared.result, 'prepared', JSON.stringify(prepared).slice(0, 3500));
    assert.ok(prepared.preparation.held.includes(openRule), JSON.stringify(prepared.preparation));
    assert.ok(prepared.changes.modified.some(change => change.id === binding));
    assert.ok(!prepared.changes.modified.some(change => change.id === openRule));
    sandbox.git('apply', '--check', join(sandbox.w, prepared.patch));
    const preparedUse = receiptForUse(prepared, 'prepared');
    const scope = { kind: 'prepared', key: prepared.key };
    const rereadPreparation = run(['try-read', task, '--check', '--request-file', '-'], {
      requestId: 'prepared-legacy-neighbor', at: preparedUse.at, subject: scope, uses: [`${row.id}:${openUse}`],
    });
    const preparedSummary = receiptForUse(rereadPreparation, 'prepared');
    assert.notEqual(preparedSummary.at, latest.at);
    const preparedDetail = checkPage(run, task, { at: preparedSummary.at, subject: scope });
    assert.ok(preparedDetail.some(item => item.kind === 'readback' && item.point?.use === openUse
      && item.position?.lines === '11-11' && item.after?.state === 'excluded' && item.input?.复用资格 === false),
      JSON.stringify(preparedDetail).slice(0, 5000));
  });
}

const contractLosses = rows => rows.filter(item => item.kind === 'contract' && item.basis === 'replay' && item.observation === 'missing');

function checkOriginRows(rows, prior, historical) {
  const comparisons = rows.filter(row => row.kind === 'readback' && row.point?.use && row.position?.source === transcriptSource
    && row.after?.state && Number(row.position.lines.split('-')[0]) <= 40);
  assert.equal(new Set(comparisons.map(row => row.position.lines)).size, 40, JSON.stringify(comparisons.slice(0, 4)));
  assert.equal(comparisons.length, 48, JSON.stringify(comparisons.slice(0, 4)));
  for (const registered of prior.registrations.filter(row => Number(row.position.lines.split('-')[0]) <= 40)) {
    const item = comparisons.find(row => row.position.lines === registered.position.lines && row.point.use === registered.point.use);
    assert.ok(item, JSON.stringify(registered));
    const isOpening = registered.point.event === openEvent;
    assert.deepEqual(item.input, inputsForObservation(registered.row));
    const excluded = isOpening && historical;
    assert.equal(item.observation, excluded ? 'different' : 'present', JSON.stringify(item));
    assert.equal(item.support, 'computed', JSON.stringify(item));
    assert.equal(item.after.state, excluded ? 'excluded' : 'hit');
    if (excluded) assert.deepEqual(item.after.different, ['复用资格']);
  }
  const byControl = id => {
    const control = prior.registrations.find(row => row.row.id === id);
    return rows.filter(row => row.position?.lines === control.position.lines && row.point?.use === control.point.use);
  };
  for (const id of ['background-copy', 'counterexample-copy']) {
    const control = byControl(id);
    assert.ok(control.some(row => row.observation === 'incomplete' && row.support === 'unknown'), JSON.stringify(control));
    assert.ok(control.every(row => row.observation !== 'different'), JSON.stringify(control));
  }
  const missing = byControl('missing-value-copy');
  assert.ok(missing.some(row => row.after?.inputGaps?.missing.includes('复用资格') && row.observation === 'incomplete'
    && !Object.hasOwn(row.input, '复用资格')), JSON.stringify(missing));
  assert.ok(missing.every(row => row.observation !== 'different'), JSON.stringify(missing));
}

test('v3.3 installed workspace automatically uses the ordinary question and preserves separate reader duties', async t => {
  const products = unpackProducts(t);
  await t.test('the first real write and subsequent SDK revision trigger an author-only use check', () => automaticCandidate(products));
  await t.test('a real old K and an authored candidate select 32 openings and preserve 16 receipt uses', t => openingMatrix(products, t));
  await t.test('the independently extracted reader cannot invoke author use checks', () => separatedReader(products));
  await t.test('changed directory source invalidates cached review, checks and read-only detail', () => rejectsChangedSource(products));
  await t.test('equivalent checks retain validation of directory files first observed on a later page',
    () => rejectsChangedSourceFromAnEarlierPage(products));
});
