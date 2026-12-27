import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { ask, createTrial, definitions, document, forms, read, records } from './fixtures/try-read.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-trial-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(base);

test('work area can actually read a submitted candidate on an empty formal branch', () => {
  const fixture = createTrial(join(base, 'local'), zip);
  const { init, observation, submit, run, trial, official, git } = fixture;
  const start = init();
  const fixed = git('rev-parse', 'HEAD').toString();
  const formal = official();
  assert.equal(trial(start, ask(), 5).results[0].status, 'unavailable');
  const front = observation(start, 'office', '1-2');
  const back = observation(start, 'restricted', '1-2');
  assert.equal(submit(start, back, definitions(front.evidence, back.evidence)).revision, 1);
  const preview = run(['review', start.task, '--summary']);
  assert.equal(preview.trial.state, 'readable');
  assert.equal(preview.trial.answered, false);
  const first = trial(start, ask());
  assert.equal(first.independence, 'author_check');
  assert.equal(first.revision, preview.trial.revision);
  assert.equal(first.results[1].status, 'no_match');
  const travel = trial(start, ask('unrelated-basis', [{ ...forms[1], id: 'expense',
    question: '差旅报销需要什么依据？' }]));
  assert.equal(travel.results[0].status, 'no_match');
  assert.deepEqual(travel.results[0].materials, []);
  assert.ok(records(first).some(row => row.claims?.some(clause => clause.text.includes('生成电子签收记录'))));
  const claim = first.results[0].materials.find(row => row.record.name === '自助柜电子交付记录');
  const fetched = trial(start, read('fetch', first.revision, { op: 'fetch', projection: 'record', refs: [claim.member.ref] }));
  assert.equal(fetched.results[0].items[0].record.id, claim.record.id);
  const proof = trial(start, read('proof', first.revision, { op: 'fetch', projection: 'evidence', refs: [claim.evidence[0]] }));
  assert.equal(proof.results[0].items[0].record.type, 'Evidence');
  const answer = { op: 'answer', requestId: 'leave-answer', questionId: 'handoff', revision: first.revision,
    answer: '交付保留电子签收记录。', refs: [claim.member.ref], unresolved: [] };
  const saved = trial(start, answer);
  assert.equal(saved.results[0].references, 'returned_for_question');
  assert.equal(saved.results[0].delivery, 'unobserved');
  assert.deepEqual(trial(start, answer), saved);
  assert.equal(trial(start, { ...answer, answer: '后来的改写' }, 2).status, 'invalid_request');
  assert.equal(trial(start, { ...answer, requestId: 'question-mismatch', questionId: 'unrelated' }, 2).status, 'invalid_request');
  assert.equal(run(['review', start.task, '--summary']).trial.answered, true);

  const observationOnly = observation(start, 'office', '3-3');
  assert.equal(trial(start, ask('unchanged')).revision, first.revision);
  const changed = [document('自助柜恢复记录', '设备领用异常恢复先核对原记录。', observationOnly.evidence)];
  assert.equal(submit(start, observationOnly, changed).revision, 2);
  assert.equal(trial(start, answer, 4).status, 'version_mismatch');
  const retest = trial(start, ask('updated', [{ ...forms[0] }]));
  assert.notEqual(retest.revision, first.revision);
  assert.ok(records(retest).some(row => row.name === '自助柜恢复记录'));
  assert.deepEqual(official(), formal);
  assert.equal(git('rev-parse', 'HEAD').toString(), fixed);
  assert.equal(git('status', '--porcelain').toString(), '');
});

test('bound reader and observer use separate capabilities and current grants', async () => {
  const fixture = createTrial(join(base, 'managed'), zip);
  let access = 'both';
  let review = true;
  let observe = true;
  let convention = true;
  const host = {
    conventionWorkspaceV: 1,
    grant(_pin, action) { return review || action !== 'review' ? { actor: 'reviewer', scope: 'workspace' } : undefined; },
    tryRead: {
      reader(_pin, session) {
        if (session !== 'reader' || access === 'none') return;
        return { actor: 'reader', scope: 'trial-reader', disclose(entry) {
          return access === 'both' || entry.evidence?.source !== 'restricted';
        } };
      },
      observer(_pin, session) {
        if (session === 'observer' && observe) return { actor: 'observer', scope: 'originals',
          disclose(entry) { return entry.source === 'office'; } };
      },
    },
  };
  const api = await fixture.managed(host, () => convention);
  const start = await fixture.initManaged(api);
  const front = await fixture.observation(start, 'office', '1-2', api.run);
  const back = await fixture.observation(start, 'restricted', '1-2', api.run);
  const observation = document('档案柜', '按原位登记即可继续核查。', front.evidence);
  const relationship = [
    { ...observation, form: 'object', detail: { type: 'Capability', name: '档案柜',
      identity: { namespace: 'trial-fixture', key: 'archive', period: '1' } } },
    { ...observation, subject: '未登记盘点册', form: 'object', detail: { type: 'Capability', name: '未登记盘点册' } },
    { ...observation, form: 'link', detail: { rel: 'uses', to: '未登记盘点册' } },
  ];
  const saved = await fixture.submit(start, back, [...definitions(front.evidence, back.evidence), ...relationship], api.run);
  assert.equal(saved.revision, 1);
  const pending = { ...forms[0], id: 'unresolved', question: '档案柜怎样关联未登记盘点册？' };
  const questions = [...forms, pending];
  const reader = api.bindTryRead({ task: start.task, session: 'reader', questions });
  const bound = { task: start.task, session: 'observer', questions: [forms[0]] };
  const at = { source: 'office', path: 'office.txt', lines: '2-2' };
  const observer = api.bindTrialObserver(bound, [at]);
  assert.deepEqual(Object.keys(reader), ['run']);
  assert.equal(observer.run, undefined);
  const initial = await reader.run(ask());
  assert.equal(initial.independence, 'host_bound');
  assert.equal(initial.contentRevision, undefined);
  const unresolved = await reader.run(ask('unresolved-work', [pending]));
  assert.equal(unresolved.results[0].status, 'partial');
  assert.ok(unresolved.results[0].gaps.some(gap => gap.includes('待核') || gap.includes('未决')));
  assert.doesNotMatch(JSON.stringify(unresolved), /未登记盘点册/);
  assert.equal((await reader.run(ask('changed', [{ ...forms[0], role: 'system administrator' }]))).status, 'denied');
  const first = await reader.run(read('page', initial.revision, { op: 'search', question: '自助柜', pageSize: 1 }));
  assert.ok(first.results[0].nextCursor);
  const answer = { op: 'answer', requestId: 'first-answer', questionId: 'handoff', revision: initial.revision,
    answer: '保留电子签收记录。', refs: [initial.results[0].materials[0].member.ref], unresolved: [] };
  assert.equal((await reader.run(answer)).results[0].result, 'saved');
  const comparison = { reader: { task: start.task, session: 'reader', questions },
    observer: bound, originals: [at], questionId: 'handoff', revision: initial.revision };
  assert.equal((await api.compareTrial(comparison)).status, 'pending');
  const independent = await observer.read('handoff', at);
  assert.match(independent.content, /生成电子签收记录/);
  const retain = { requestId: 'first-observation', observation: '原文明确电子签收。', refs: [independent.ref] };
  assert.equal((await observer.retain('handoff', retain)).result, 'saved');
  const compared = await api.compareTrial(comparison);
  assert.equal(compared.status, 'ok');
  assert.equal(compared.answer.answer, answer.answer);
  assert.equal(compared.original.observation, retain.observation);
  await assert.rejects(observer.retain('handoff', { ...retain, observation: '换一份首答' }), { result: 'invalid_arguments' });
  await assert.rejects(observer.read('handoff', { source: 'restricted', path: 'restricted.txt' }), { result: 'out_of_scope' });
  assert.equal((await reader.run(ask('same-view'))).revision, initial.revision);

  access = 'public';
  const page = read('continued', initial.revision, { op: 'search', question: '自助柜', pageSize: 1, cursor: first.results[0].nextCursor });
  assert.equal((await reader.run(page)).status, 'version_mismatch');
  assert.equal((await reader.run(answer)).status, 'version_mismatch');
  await assert.rejects(api.compareTrial(comparison), { result: 'stale_input' });
  const narrow = await reader.run(ask('narrow'));
  assert.match(JSON.stringify(narrow), /电子签收记录/);
  assert.doesNotMatch(JSON.stringify(narrow), /夜间|维护通行|office.txt|restricted.txt/);
  assert.equal((await reader.run({ ...page, revision: narrow.revision })).status, 'version_mismatch');
  access = 'none';
  assert.equal((await reader.run(ask('revoked'))).status, 'denied');
  access = 'both';
  convention = false;
  assert.equal((await reader.run(answer)).status, 'stale_input');
  const reviewWithoutConvention = await api.run(['review', start.task, '--summary']);
  assert.equal(reviewWithoutConvention.trial.state, 'unavailable');
  convention = true;
  review = false;
  assert.equal((await reader.run(answer)).status, 'denied');
  assert.equal((await api.run(['try-read', start.task, '--request-file', '-'], JSON.stringify(ask()))).status, 'denied');
  review = true;
  observe = false;
  await assert.rejects(observer.retain('handoff', retain), { result: 'out_of_scope' });
  writeFileSync(join(fixture.publicRoot, 'office.txt'), 'Changed fixed source');
  assert.equal((await reader.run(answer)).status, 'stale_input');
});

test('an unregistered stage leaves a precise clause available without a point match', () => {
  const fixture = createTrial(join(base, 'stage'), zip);
  writeFileSync(join(fixture.publicRoot, 'deliver.mjs'), "export function deliver() { return 'RECORDED'; }\n");
  const start = fixture.init();
  const exit = start.inventory.find(row => row.kind === 'exit' && row.entry === 'deliver');
  assert.ok(exit?.evidence[0]);
  const known = fixture.run(['read', start.task, '--item', start.next.item, '--source', 'office',
    '--path', 'deliver.mjs', '--lines', '1-1']);
  const claim = { scope: '设备发放', kind: 'implementation', evidence: [exit.evidence[0]] };
  const object = (subject, name, type) => ({ ...claim, subject, text: name, form: 'object',
    detail: { type, name, identity: { namespace: 'trial-fixture', key: subject, period: '1' } } });
  const rule = {
    ...claim, form: 'rule', subject: 'handoff-rule', text: '设备发放完成后写入交付回执。',
    detail: { controls: 'delivery', applies_to: 'equipment', stateless: '写交付回执与旧状态无关',
      branches: [{ id: 'recorded', exit: exit.id, event: 'deliver', when: {}, evidence: [exit.evidence[0]],
        effect: { state: 'unchanged', returns: exit.returns, sends: [] } }] },
  };
  const claims = [object('delivery', '设备发放', 'Capability'), object('equipment', '设备发放交付', 'Scenario'), rule];
  const submitted = fixture.run(['submit', start.task, '--item', start.next.item, '--file', '-'], {
    workspace: start.workspace, task: start.task, item: start.next.item, input: known.input, revision: known.revision,
    inventory: [{ id: 'delivery-event', by: 'read', kind: 'event', name: 'deliver', on: 'delivery',
      conditions: {}, evidence: [known.evidence] }],
    claims,
  });
  assert.equal(submitted.revision, 1);
  const first = fixture.trial(start, ask('point-search', [{ ...forms[0], question: '设备发放交付回执' }]));
  assert.equal(first.results[0].status, 'partial');
  assert.ok(first.results[0].gaps.some(gap => gap.includes('阶段未登记')), JSON.stringify(first.results[0].gaps));
  const capability = first.results[0].materials.find(row => row.record.type === 'Capability');
  const page = first.results[0].materials.find(row => row.record.type === 'BusinessRule');
  assert.ok(page?.record.claims[0]);
  const ref = first.results[0].findings.find(finding => finding.rule?.ref?.includes(page.record.id))?.rule.ref;
  assert.ok(ref?.startsWith(first.revision + '/'));
  const point = fixture.trial(start, read('rules-at-stage', first.revision,
    { op: 'rulesFor', controls: capability.member.ref, event: 'deliver', stage: 'verify' }));
  assert.equal(point.results[0].status, 'partial');
  assert.deepEqual(point.results[0].items, []);
  assert.ok(point.results[0].gaps.some(gap => gap.includes('阶段未登记')));
  const precise = fixture.trial(start, read('clause', first.revision, { op: 'fetch', projection: 'clause', refs: [ref] }));
  assert.equal(precise.results[0].items[0].clause.text, rule.text);
  assert.equal(precise.results[0].items[0].rule.stage, undefined);
});

test('opposing values are withheld in either order while an unaffected field remains readable', () => {
  const fixture = createTrial(join(base, 'conflict'), zip);
  fixture.init();
  function runWith(values, label) {
    const start = fixture.run(['build', '--source', 'office', '--goal-file', '-'], '设备领用核实 ' + label);
    const { input, revision, evidence } = fixture.observation(start, 'office', '1-2');
    const baseClaim = { subject: 'handoff', kind: 'implementation', scope: '设备领用', evidence: [evidence] };
    const actor = { ...baseClaim, form: 'object', text: '自助柜交付', detail: { type: 'Capability',
      name: '自助柜交付', identity: { namespace: 'trial-fixture', key: 'handoff', period: '1' } } };
    const field = (name, value) => ({ ...baseClaim, form: 'field', text: name, detail: { name, value } });
    const proposal = [actor, ...values.map(value => field('显示格式', value)), field('留存方式', '电子签收')];
    assert.equal(fixture.submit(start, { input, revision }, proposal).revision, 1);
    const first = fixture.trial(start, ask('field', [{ ...forms[0], question: '自助柜交付' }]));
    const record = records(first).find(row => row.name === '自助柜交付');
    assert.deepEqual(record?.fields?.map(row => row.value), ['电子签收']);
    assert.doesNotMatch(JSON.stringify(first), /PDF方案|网页方案/);
    assert.ok(first.results[0].gaps.some(gap => /候选.*(冲突|未决)/.test(gap)));
    return record;
  }
  assert.deepEqual(runWith(['PDF方案', '网页方案'], '一'), runWith(['网页方案', 'PDF方案'], '二'));
});

test('a late revision limits only a disputed position and a later accepted correction reopens it', () => {
  const fixture = createTrial(join(base, 'competing'), zip);
  const start = fixture.init();
  const step = fixture.observation(start, 'office', '1-2');
  const actor = (subject, name) => ({ subject, text: name, form: 'object', scope: '设备领用', kind: 'implementation',
    evidence: [step.evidence], detail: { type: 'Capability', name,
      identity: { namespace: 'competition', key: subject, period: '1' } } });
  const claims = value => [actor('other', '柜台资格审核'), actor('editing', '交付凭证'),
    { ...actor('editing', '交付凭证'), form: 'field', detail: { name: '回执形式', value } }];
  assert.equal(fixture.submit(start, step, claims('电子值')).revision, 1);
  const asLate = (args, body) => fixture.run(args, body, 4);
  assert.equal(fixture.submit(start, step, claims('两联值'), asLate).result, 'revision_conflict');
  const question = { ...forms[0], question: '柜台资格审核和交付凭证是什么？' };
  const first = fixture.trial(start, ask('disputed', [question]));
  assert.ok(records(first).some(record => record.name === '柜台资格审核'));
  assert.doesNotMatch(JSON.stringify(first), /电子值|两联值/);
  const { next } = fixture.run(['resume', start.task, '--item', start.next.item]);
  assert.equal(fixture.submit(start, next, claims('更正方式')).revision, 2);
  const corrected = fixture.trial(start, ask('settled', [question]));
  assert.ok(records(corrected).some(record => record.name === '柜台资格审核'));
  assert.match(JSON.stringify(corrected), /更正方式/);
  assert.ok(corrected.results[0].gaps.every(gap => !/竞争|未决/.test(gap)));
});

test('a late revision adding a member keeps the accepted object and statement readable', () => {
  const fixture = createTrial(join(base, 'competing-addition'), zip);
  const start = fixture.init();
  const step = fixture.observation(start, 'office', '1-2');
  const claim = { subject: 'handoff', kind: 'implementation', scope: '设备领用', evidence: [step.evidence] };
  const actor = (subject, name) => ({ ...claim, subject, text: name, form: 'object',
    detail: { type: 'Capability', name, identity: { namespace: 'competition', key: subject, period: '1' } } });
  const accepted = '交付时保留电子签收记录。';
  const competing = '补发时需要额外登记批次编号。';
  const statement = text => ({ ...claim, form: 'claim', text });
  const recordsWith = value => [actor('handoff', '自助柜交付凭证'), actor('other', '柜台资格审核'),
    statement(accepted), { ...claim, form: 'field', text: '留存时长', detail: { name: '留存时长', value } }];
  assert.equal(fixture.submit(start, step, recordsWith('三天')).revision, 1);
  const asLate = (args, body) => fixture.run(args, body, 4);
  assert.equal(fixture.submit(start, step, [...recordsWith('三天'), statement(competing)], asLate).result, 'revision_conflict');

  const question = { ...forms[0], question: '自助柜交付凭证' };
  function check(requestId, duration) {
    const result = fixture.trial(start, ask(requestId, [question]));
    const record = records(result).find(row => row.name === '自助柜交付凭证');
    assert.deepEqual(record?.claims.map(row => row.text), [accepted]);
    assert.deepEqual(record.fields.map(row => row.value), [duration]);
    assert.equal(result.results[0].status, 'partial');
    assert.ok(result.results[0].gaps.some(gap => /竞争|未决/.test(gap)));
    assert.ok(!JSON.stringify(result).includes(competing));
  }
  check('addition-disputed', '三天');
  const { next } = fixture.run(['resume', start.task, '--item', start.next.item]);
  assert.equal(fixture.submit(start, next, recordsWith('七天')).revision, 2);
  check('unrelated-correction', '七天');
});

test('a late revision distinguishes an unseen statement from a withdrawal', async t => {
  const accepted = '交付时保留电子签收记录。';
  const other = '补发时登记批次编号。';
  async function check(name, sawAccepted) {
    await t.test(name, () => {
      const fixture = createTrial(join(base, name), zip);
      const start = fixture.init();
      const before = fixture.observation(start, 'office', '1-2');
      const claim = { subject: 'handoff', kind: 'implementation', scope: '设备领用', evidence: [before.evidence] };
      const actor = { ...claim, form: 'object', text: '自助柜交付凭证', detail: { type: 'Capability', name: '自助柜交付凭证',
        identity: { namespace: 'competition', key: 'handoff', period: '1' } } };
      const statement = text => ({ ...claim, form: 'claim', text });
      const after = fixture.submit(start, before, [actor, statement(accepted), ...sawAccepted ? [statement(other)] : []]);
      assert.equal(after.revision, 1);
      if (sawAccepted) {
        const { next } = fixture.run(['resume', start.task, '--item', start.next.item]);
        assert.equal(fixture.submit(start, next, [actor, statement(accepted), statement(other),
          { ...claim, form: 'field', text: '留存时长', detail: { name: '留存时长', value: '三天' } }]).revision, 2);
      }
      const { input, revision } = sawAccepted ? after.next : before;
      const asLate = (args, body) => fixture.run(args, body, 4);
      assert.equal(fixture.submit(start, { input, revision }, [actor, statement(other)], asLate).result, 'revision_conflict');
      const result = fixture.trial(start, ask('competing-statement', [{ ...forms[0], question: '自助柜交付凭证' }]));
      const record = records(result).find(row => row.name === '自助柜交付凭证');
      assert.deepEqual(record?.claims?.map(row => row.text), [sawAccepted ? other : accepted]);
      assert.equal(result.results[0].status, 'partial');
      assert.ok(result.results[0].gaps.some(gap => /竞争|未决/.test(gap)));
      assert.ok(!JSON.stringify(result).includes(sawAccepted ? accepted : other));
    });
  }
  await check('unseen-accepted-statement', false);
  await check('withdrawal-from-base', true);
});

test('a legacy clause without citations still leaves an unrelated candidate readable', () => {
  const fixture = createTrial(join(base, 'legacy-proof'), zip);
  const record = ['---', 'id: legacy', 'type: BusinessRule', 'name: 旧登记要求', 'claims:', '  - id: check',
    '    label: 查验登记', '    kind: observation', '    text: 原来需要登记', '    scope: 旧制度', '---', '# 旧登记要求', ''].join('\n');
  writeFileSync(join(fixture.k, 'legacy.md'), record);
  fixture.git('add', 'legacy.md');
  fixture.git('commit', '-qm', 'add old record');
  const start = fixture.init();
  const proof = fixture.observation(start, 'office', '1-2');
  assert.equal(fixture.submit(start, proof, [definitions(proof.evidence, proof.evidence)[0]]).revision, 1);
  const first = fixture.trial(start, ask('older-page', [forms[0], { ...forms[1], question: '旧登记要求' }]));
  assert.ok(records(first).some(row => row.name === '自助柜电子交付记录'));
  assert.equal(first.results[1].status, 'partial');
  const old = fixture.trial(start, read('legacy-clause', first.revision, { op: 'fetch', refs: ['legacy/check'],
    projection: 'clause' }, 'unrelated'));
  assert.ok(old.results[0].gaps.length);
});

test('structured blocks coexist with legacy conflicts that have only record identity', async () => {
  const fixture = createTrial(join(base, 'mixed-conflicts'), zip);
  const compiled = pathToFileURL(join(fixture.w, 'kit/app/production/try-read-view.mjs'));
  const { candidateContents } = await import(compiled);
  const prior = ['blocked-field', 'type-conflict'].map(id => ({ path: id + '.md',
    record: { id, name: id, type: 'Capability', evidence: [],
      fields: [{ id: 'value', name: 'field', value: 'candidate', evidence: [] }] } }));
  const changes = { added: [], modified: [], pending: [], unknown: [], decisions: [],
    blocked: [{ record: 'blocked-field', member: 'value', reason: 'conflict' }],
    conflicts: [{ id: 'type-conflict', kind: 'identity', before: 'Capability', after: 'Scenario' }] };
  const context = candidateContents({}, [{ task: { workspace: 'w', task: 't', sources: [] },
    observations: [], submissions: [] }], prior, changes);
  assert.deepEqual([...context.blocked], ['type-conflict']);
  assert.deepEqual([...context.withheld], ['blocked-field/fields/value']);
});
