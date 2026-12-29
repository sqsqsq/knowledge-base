import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildProduct } from '../scripts/build.mjs';

const directory = mkdtempSync(join(tmpdir(), 'kb-result-evidence-'));
after(() => rmSync(directory, { recursive: true, force: true }));
buildProduct(directory, { edition: 'standard', role: 'workspace' });
const load = name => import(pathToFileURL(join(directory, 'kit', name + '.mjs')).href);
const { policy } = await load('knowledge/policy');
const { parsePage, renderRecord, views } = await load('knowledge/format');
const { projectAudience, projectPublished } = await load('adapters/publication/enterprise-projection');
const { candidateView } = await load('adapters/providers/candidate');
const { projectionFileQuery } = await load('shared/projection-query');
const { assemble, enterpriseReading, installationV2 } = await load('api/access');
const { createIndex } = await load('adapters/index/build/schema');
const { writeProjectionEvents } = await load('adapters/index/build/projection');
const { canonical, digest } = await load('shared/values');
const { inspectCoverage } = await load('knowledge/reconstruction/coverage-review');

const proof = 'proof.authorization';
const target = 'desk-policy';
const use = 'use.desk';
const controls = 'object.request';
const at = '2026-12-03';
const start = '2026-01-01';
const point = { event: 'submit', stage: 'evaluate', time_basis: 'submitted_at', zone: 'Asia/Shanghai' };
const inputs = { ...point, use, risk: 'high' };
const origin = { namespace: target, revision: 'a'.repeat(40), blob: 'b'.repeat(40) };
const view = { target, audience: 'staff', snapshot: 'm1', namespace: target, lineage: 'auth-policy',
  semanticVersion: 'kb.reading/1', knownAt: '2026-12-10', policy: 'staff-policy', restricted: false };

function material() {
  const rule = {
    id: 'rule.auth', type: 'BusinessRule', name: '审核要求', format: 'kb.record/2', controls, applies_to: use,
    ...point, kind: 'requirement', stateless: '受理不依赖前态', scope: 'desk', evidence: [proof],
    claims: [{
      id: 'c1', rev: 1, label: '高风险', text: '等待并复核', valid: { from: start, until: 'open' },
      when: { risk: 'high' }, effect: { returns: 'wait', verify_consent: true },
      evidence: [proof], approval: { scope: 'desk', authority: 'decision.desk', from: start },
    }],
  };
  const decision = { id: 'decision.desk', type: 'Decision', name: '受理要求批准', status: 'approved',
    scope: 'desk', authority: '合成审批人', from: start, evidence: [proof], authorizes: ['rule.auth/c1@1'] };
  const records = [
    { id: controls, type: 'Capability', name: '受理申请', evidence: [proof] },
    { id: use, type: 'Scenario', name: '人工受理', evidence: [], links: [
      { id: 'intake', rel: 'uses', to: controls, kind: 'observation', scope: 'desk', evidence: [proof] },
    ] },
    { id: proof, type: 'Evidence', name: '受理规程', evidence: [], version: 'desk/1', location: 'section 1' },
    rule, decision,
  ];
  return { rule, decision, records };
}

const limit = (affects, slots) => ({ id: 'needs-check', text: '适用依据待核', affects, evidence: [proof],
  ...(slots === undefined ? {} : { slots }) });

function materialize(records, hidden = new Set(), snapshot = view.snapshot) {
  const members = records.map(source => {
    const path = 'kb/' + source.id + '.md';
    const content = renderRecord(source);
    const { record, body } = parsePage(path, content);
    return { record, content, body, origin: { ...origin, path }, visible: !hidden.has(source.id) };
  });
  return { members, file: projectAudience({ ...view, snapshot }, members) };
}

function enterpriseReader(file) {
  return enterpriseReading({ cursorKey: Buffer.alloc(32, 7),
    bind: () => ({ target, audience: view.audience, tenant: 'fixture', reader: 'desk',
      views: [{ ...file.view, exact: 'verified', search: 'pending', commitment: 'independent' }], current: file.view.snapshot }),
    query: projectionFileQuery(file),
  });
}

function suite(reader, extra = {}) {
  const legacy = () => { throw new Error('V2 must use the formal reading port'); };
  legacy.binding = () => ({ task: 'intake', at, ...extra });
  return assemble(legacy, reader);
}

function request(values = inputs) {
  return {
    v: 'kb.consume/2', requestId: 'prepare', op: 'prepare', target, task: 'intake', snapshot: view.snapshot,
    goal: '复核人工受理', changes: [{ kind: '调整', item: controls, from: '旧处理', to: '新处理' }],
    eventAt: at, values, scope: [],
  };
}

function observations(records, values = inputs) {
  const { members, file } = materialize(records);
  const prepared = suite(enterpriseReader(file))(request(values));
  const judgments = prepared.findings.flatMap(row => row.judgment?.use === use ? [row.judgment] : []);
  assert.equal(judgments.length, 1, JSON.stringify(prepared));
  const result = policy(members.map(row => row.record), { at, values }, view.snapshot).results[0]?.result;
  return { result, judgment: judgments[0], prepared };
}

const valuesOf = rows => rows.map(({ slot, value }) => [slot, value]).sort(([a], [b]) => a.localeCompare(b));

function compare(records, expected, values) {
  const read = observations(records, values);
  assert.deepEqual(valuesOf(read.judgment.values), expected, 'normal consumption');
  assert.deepEqual(valuesOf(read.result?.detail.outcomes ?? []), expected, 'production policy');
  return read;
}

test('record and condition uncertainty keep the same approved outcomes in policy and formal preparation', () => {
  const { rule, decision, records } = material();
  const both = [['returns', 'wait'], ['verify_consent', true]];
  compare(records, both);
  decision.slots = ['returns'];
  compare(records, [['returns', 'wait']]);
  delete decision.slots;
  for (const affected of ['c1', 'risk', 'rule.auth/c1']) {
    rule.unknown = [limit([affected])];
    compare(records, []);
  }
  delete rule.unknown;
  compare(records, [], { ...inputs, risk: 'low' });
  const { risk: missing, ...withoutRisk } = inputs;
  compare(records, [], withoutRisk);
});

test('a possible approved exception blocks only its competing result', () => {
  const { rule, decision, records } = material();
  rule.claims.push({ ...rule.claims[0], id: 'c2', label: '拒绝', effect: { returns: 'reject' } });
  decision.authorizes.push('rule.auth/c2@1');
  compare(records, [['verify_consent', true]]);
  rule.unknown = [limit(['c2'])];
  const result = compare(records, [['verify_consent', true]]);
  assert.ok(result.judgment.undecided.some(item => item.why === 'conditions' && item.slots.includes('returns')));
  assert.equal(result.result.signal, 'conditions_missing');
  decision.authorizes.pop();
  compare(records, [['returns', 'wait'], ['verify_consent', true]]);
});

test('a local uncertainty preserves only independently approved outcomes', () => {
  const { rule, decision, records } = material();
  rule.unknown = [limit(['c1'], ['verify_consent'])];
  let answer = compare(records, [['returns', 'wait']]);
  assert.deepEqual(answer.judgment.findings[0].pendingSlots, { verify_consent: ['适用依据待核'] });
  assert.equal(answer.prepared.registration.rules[0].context.unknown[0].slots[0], 'verify_consent');
  assert.equal(answer.result.signal, 'outcomes_missing');

  for (const malformed of [[], ['unregistered'], ['returns', 'returns']]) {
    rule.unknown = [limit(['c1'], malformed)];
    compare(records, []);
  }
  rule.unknown = [limit(['verify_consent'], ['verify_consent'])];
  compare(records, []);
  rule.unknown = [limit(['verify_consent'])];
  compare(records, [['returns', 'wait'], ['verify_consent', true]]);
  rule.unknown = [limit(['c1'], ['verify_consent'])];
  decision.slots = ['verify_consent'];
  compare(records, []);
});

test('only a complete proof alternative with the common basis supports its result', () => {
  const { rule, records } = material();
  const returns = 'proof.return';
  const manual = 'proof.manual';
  const independent = 'proof.receipt';
  const missing = 'proof.not-retained';
  const clause = rule.claims[0];
  for (const id of [returns, manual, independent]) {
    records.push({ id, type: 'Evidence', name: id, evidence: [], location: 'line 8', version: 'desk/1' });
  }
  clause.evidence = [proof, returns, manual, missing];
  clause.support = { shared: [[proof]], slots: { returns: [[returns]], verify_consent: [[manual, missing]] } };
  let answer = compare(records, [['returns', 'wait']]);
  assert.deepEqual(answer.result.detail.outcomes[0].evidence, [proof, returns]);
  assert.deepEqual(answer.judgment.values[0].evidence, [proof, returns].map(ref => origin.revision + '/' + ref));
  assert.deepEqual(answer.judgment.findings[0].pendingSlots, { verify_consent: ['本结果依据未取得'] });

  clause.evidence.push(independent);
  clause.support.slots.verify_consent.push([independent]);
  answer = compare(records, [['returns', 'wait'], ['verify_consent', true]]);
  assert.deepEqual(answer.judgment.values.find(row => row.slot === 'verify_consent').evidence,
    [proof, independent].map(ref => origin.revision + '/' + ref));

  clause.support.shared = [[proof, missing]];
  compare(records, []);
  clause.support.shared = [[proof]];
  clause.evidence = clause.evidence.filter(ref => ref !== manual);
  compare(records, []);
});

test('the offline SQLite reader rebases support and limits with its exact proofs', () => {
  const result = material();
  const localProof = 'proof.verification';
  result.records.push({ id: localProof, type: 'Evidence', name: '复核规程', evidence: [], version: 'desk/1', location: 'line 9' });
  result.rule.claims[0].evidence = [proof, localProof];
  result.rule.claims[0].support = { shared: [[proof]], slots: { verify_consent: [[localProof]] } };
  result.rule.unknown = [limit(['c1'], ['verify_consent'])];
  const { file } = materialize(result.records);
  const revised = 'c'.repeat(40);
  const sqlite = sqliteReader(file, revised);
  const response = sqlite(request());
  const judgment = response.findings.find(row => row.judgment?.use === use)?.judgment;
  assert.ok(judgment, JSON.stringify(response));
  assert.deepEqual(valuesOf(judgment.values), [['returns', 'wait']]);
  assert.deepEqual(judgment.values[0].evidence, [revised + '/' + proof]);
  assert.deepEqual(judgment.findings[0].rule.support.slots.verify_consent, [[revised + '/' + localProof]]);
  assert.deepEqual(judgment.findings[0].pendingSlots, { verify_consent: ['适用依据待核'] });
});

function sqliteReader(file, revised = origin.revision, withdrawn = []) {
  const root = mkdtempSync(join(directory, 'offline-'));
  const path = join(root, 'offline.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(createIndex);
    writeProjectionEvents(db, file.events, row => row.namespace + '/' + row.path);
    db.prepare('INSERT INTO metadata VALUES (?, ?)').run('sealed', JSON.stringify({
      ...file.view, format: 2, scope: file.view.policy, processor: 'a'.repeat(64), revision: revised,
      sources: [{ namespace: view.namespace, lineage: view.lineage, revision: revised }],
      rebases: { [origin.revision]: revised },
    }));
  } finally {
    db.close();
  }
  writeFileSync(join(root, 'kb.reading.json'), JSON.stringify({
    format: 2, cursorKey: 'b'.repeat(64), targets: [{ id: target, audience: view.audience, current: view.snapshot,
      principal: { tenant: 'fixture', reader: 'desk' }, withdrawn,
      snapshots: [{ snapshot: view.snapshot, knownAt: view.knownAt, path: 'offline.sqlite' }] }],
  }));
  return suite(installationV2(root));
}

test('a withheld proof hides the clause rather than showing one of its results', () => {
  const { rule, records } = material();
  const restricted = 'proof.not-for-desk';
  rule.claims[0].support = { shared: [[proof]], slots: { verify_consent: [[restricted]] } };
  rule.claims[0].evidence.push(restricted);
  records.push({ id: restricted, type: 'Evidence', name: '内部仅供复核', evidence: [], version: 'desk/1', location: 'page 4' });
  const file = materialize(records, new Set([restricted])).file;
  const prepared = suite(enterpriseReader(file))(request());
  assert.ok(!JSON.stringify(prepared).includes(restricted));
  assert.deepEqual(prepared.findings.flatMap(row => row.judgment?.values ?? []), []);
});

test('actual handoff supports the available result and keeps a local uncertainty open', () => {
  const { rule, records } = material();
  const localProof = 'proof.consent';
  rule.claims[0].evidence.push(localProof);
  rule.claims[0].support = { shared: [[proof]], slots: { verify_consent: [[localProof]] } };
  records.push({ id: localProof, type: 'Evidence', name: '复核动作依据', evidence: [], version: 'desk/1' });
  rule.unknown = [limit(['c1'], ['verify_consent'])];
  const { file } = materialize(records);
  const reader = enterpriseReader(file);
  const scope = [{ use, state: '包含', owner: '业务负责人', reason: '人工受理' }];
  const original = suite(reader, { scope })(request()).registration;
  const row = original.rules[0];
  const statement = {
    id: 'verify', ref: row.ref, use, where: '接收结果/人工受理', purpose: 'requirement',
    conditions: { all: [row.when, { ...point, use: [use] }] }, modality: 'must',
    disposition: 'use', reason: '依已核结果写入',
    results: [{ slot: 'returns', value: 'wait', basis: [row.ref] }, { slot: 'verify_consent', value: true, basis: [row.ref] }],
  };
  const { rules: omitted, ...document } = original;
  const actual = { revision: 'actual-1', purpose: 'requirement', content: JSON.stringify({ ...document, statements: [statement] }) };
  const receive = actual => suite(reader, { registration: original, scope, actuals: [
    { stage: 'receive', revision: actual.revision, digest: digest(actual.content), where: '正式接收副本' },
  ] })({ ...request(), requestId: 'receive', op: 'receive', actual }).check;
  const check = receive(actual);
  assert.deepEqual(check.purposes.map(({ slot, state }) => [slot, state]), [
    ['returns', 'supported'], ['verify_consent', 'limited'],
  ], JSON.stringify(check));
  assert.equal(check.usable, false);
  statement.results[0].basis.push(origin.revision + '/' + localProof);
  const misplaced = receive({ ...actual, content: JSON.stringify({ ...document, statements: [statement] }) });
  assert.equal(misplaced.purposes.find(row => row.slot === 'returns').state, 'missing_basis');
});

test('an audience cut cannot settle a point when it withholds a potentially competing requirement', () => {
  const { rule, decision, records } = material();
  const restricted = 'proof.other-path';
  const alternate = {
    ...rule, id: 'rule.another-path', name: '另一途径',
    claims: [{ ...rule.claims[0], effect: { returns: 'refer' }, evidence: [restricted] }],
  };
  decision.authorizes.push(alternate.id + '/c1@1');
  records.push(alternate, { id: restricted, type: 'Evidence', name: '受限处理规程', evidence: [], version: 'desk/1', location: '4' });
  compare(records, [['verify_consent', true]]);
  const file = materialize(records, new Set([restricted])).file;
  const prepared = suite(enterpriseReader(file))(request());
  const judgment = prepared.findings.find(row => row.judgment?.use === use)?.judgment;
  assert.ok(judgment, JSON.stringify(prepared));
  assert.deepEqual(judgment.values, []);
  assert.ok(!JSON.stringify(prepared).includes(restricted));
  const full = materialize(records).file;
  const withdrawn = sqliteReader(full, origin.revision, [alternate.id])(request());
  assert.deepEqual(withdrawn.findings.find(row => row.judgment?.use === use).judgment.values, []);
  assert.ok(!JSON.stringify(withdrawn).includes(restricted));
});

test('changing a local limit reopens that result without reopening its independent neighbor', () => {
  const { rule, records } = material();
  records.push({ ...rule, id: 'rule.secondary', name: '另一风险组', claims: [{ ...rule.claims[0],
    when: { risk: 'low' }, approval: { ...rule.claims[0].approval, authority: 'decision.secondary' } }] },
  { ...records.at(-1), id: 'decision.secondary', authorizes: ['rule.secondary/c1@1'] });
  const scope = [{ use, state: '包含', owner: '业务负责人', reason: '人工受理' }];
  const original = suite(enterpriseReader(materialize(records).file), { scope })(request());
  const checkpoint = original.investigation.checkpoint;
  assert.ok(checkpoint);
  rule.unknown = [limit(['c1'], ['verify_consent'])];
  const next = suite(enterpriseReader(materialize(records, new Set(), 'm2').file), { scope, checkpoint })({
    ...request(), requestId: 'another', snapshot: 'm2',
  });
  const affected = 'result:' + digest(canonical(['rule.auth/c1', 'verify_consent']));
  const reopenedResults = response => response.investigation.reopened.filter(row => row.id.startsWith('result:')).map(row => row.id);
  assert.deepEqual(next.investigation.removed, []);
  assert.deepEqual(reopenedResults(next), [affected]);
  assert.deepEqual(valuesOf(next.findings.find(row => row.judgment?.use === use).judgment.values), [['returns', 'wait']]);

  const oldCheckpoint = { ...checkpoint, judgments: checkpoint.judgments.filter(row => !row.id.startsWith('result:')) };
  const upgraded = suite(enterpriseReader(materialize(records, new Set(), 'm2').file),
    { scope, checkpoint: oldCheckpoint })({ ...request(), requestId: 'upgraded', snapshot: 'm2' });
  assert.deepEqual(upgraded.investigation.removed, []);
  assert.deepEqual(reopenedResults(upgraded), [affected]);

  delete rule.unknown;
  const restored = suite(enterpriseReader(materialize(records, new Set(), 'm3').file),
    { scope, checkpoint: next.investigation.checkpoint })({ ...request(), requestId: 'restored', snapshot: 'm3' });
  assert.deepEqual(restored.investigation.removed, []);
  assert.deepEqual(reopenedResults(restored), [affected]);
  assert.deepEqual(valuesOf(restored.findings.find(row => row.judgment?.use === use).judgment.values),
    [['returns', 'wait'], ['verify_consent', true]]);

  const remaining = records.filter(row => row !== rule);
  const removed = suite(enterpriseReader(materialize(remaining, new Set(), 'm4').file),
    { scope, checkpoint: restored.investigation.checkpoint })({ ...request(), requestId: 'withdrawn', snapshot: 'm4' });
  assert.deepEqual(removed.investigation.removed, ['rule.auth/c1']);
});

test('a same-page cut keeps a visible control point unsettled for trial and both publication selections', () => {
  const { rule, records } = material();
  const hidden = 'rule.auth/c2';
  const otherDecision = { ...records.at(-1), id: 'decision.other', authorizes: [hidden + '@1'] };
  rule.claims.push({ ...rule.claims[0], id: 'c2', label: '独立例外', effect: { returns: 'reject' },
    approval: { ...rule.claims[0].approval, authority: otherDecision.id } });
  records.push(otherDecision);
  compare(records, [['verify_consent', true]]);

  const { members } = materialize(records);
  const byId = new Map(members.map(row => [row.record.id, row]));
  const pages = members.map(row => ({ object: row.record.id, version: row.origin.revision, semantic: 'approved' }));
  const manifest = { target, snapshot: view.snapshot, audience: view.audience, pages, paths: [] };
  const { target: _, snapshot: __, audience: ___, restricted: ____, ...configuration } = view;
  const trial = candidateView({
    task: { workspace: 'desk', task: 'fixture', guide: view.semanticVersion },
    contentRevision: 'candidate-cut', pages: members.map(row => ({ ...row, path: row.origin.path })),
    blocked: new Set(), withheld: new Set(), affected: new Map(), evidence: new Map(),
    byId: new Map(records.map(row => [row.id, row])), owner: id => id, changed: new Set(),
  }, { actor: 'trial-reader', scope: 'desk', disclose: item => item.member !== hidden });
  const published = projectPublished(manifest, configuration, id => byId.get(id), [], [hidden]);
  const sealed = projectPublished({ ...manifest, pages: pages.map(page => page.object === rule.id ?
    { ...page, clauses: [{ id: 'rule.auth/c1' }] } : page) }, configuration, id => byId.get(id));
  for (const [reader, target, snapshot] of [
    [trial.read(Buffer.alloc(32, 7), '复核人工受理'), trial.target, trial.revision],
    ...[published, sealed].map(file => [enterpriseReader(file), file.view.target, file.view.snapshot]),
  ]) {
    const prepared = suite(reader)({ ...request(), target, snapshot });
    const judgment = prepared.findings.find(row => row.judgment?.use === use)?.judgment;
    assert.ok(judgment, JSON.stringify(prepared));
    assert.deepEqual(judgment.values, []);
    assert.ok(!JSON.stringify(prepared).includes(hidden));
  }
});

test('a verified order cannot cover a restricted result when the competing condition is missing', () => {
  const { rule, records } = material();
  rule.claims[0].when = { always: true };
  const other = 'rule.auth/c2@1';
  const order = { ...records.at(-1), id: 'decision.default', authorizes: ['rule.auth/order@1'] };
  const second = { ...records.at(-1), id: 'decision.special', authorizes: [other] };
  rule.claims.push({ ...rule.claims[0], id: 'c2', label: '例外', when: { risk: 'high' },
    effect: { returns: 'reject', verify_consent: true },
    approval: { ...rule.claims[0].approval, authority: second.id } });
  rule.precedence = [{ id: 'order', rev: 1, over: 'c1@1', under: ['c2@1'], when: 'intersection',
    slots: ['returns'], authority: order.id, evidence: [proof] }];
  records.push(order, second);
  const { risk: _risk, ...missingRisk } = inputs;
  rule.unknown = [limit(['c2'], ['returns'])];
  compare(records, [['verify_consent', true]], missingRisk);
  compare(records, [['verify_consent', true], ['verify_consent', true]], inputs);
  rule.unknown = [limit(['c2'], ['verify_consent'])];
  compare(records, [['returns', 'wait'], ['verify_consent', true]], missingRisk);
  compare(records, [['returns', 'wait'], ['verify_consent', true]], { ...inputs, risk: 'low' });
});

test('legacy preparation requires a complete point and still decides a fully read point without a planned change', () => {
  const { rule, records } = material();
  const competitor = 'rule.other';
  const restrictedProof = 'proof.restricted';
  const alternate = {
    ...rule, id: competitor, name: '例外决定',
    claims: [{ ...rule.claims[0], effect: { returns: 'reject' }, evidence: [restrictedProof],
      when: { risk: 'low' }, approval: { ...rule.claims[0].approval, authority: 'decision.other' } }],
  };
  records.push(alternate, { ...records.at(-1), id: 'decision.other', authorizes: [competitor + '/c1@1'] },
    { id: restrictedProof, name: '例外原文', type: 'Evidence', evidence: [], location: 'part 2' });
  for (const cut of [undefined, 'page', 'proof', 'table', 'no change', 'unsupported', 'unavailable', 'partial', 'known conflict']) {
    alternate.claims[0].when.risk = cut === undefined || cut === 'no change' || cut === 'table' ? 'low' : 'high';
    const available = cut === 'page' ? records.filter(row => row.id !== competitor) : records;
    const projection = views(available, view.snapshot);
    const catalog = projection.catalog;
    const pages = new Map(projection.pages.map(page => [page.id, page]));
    const send = call => {
      const base = { ...call, snapshot: view.snapshot };
      if (call.op === 'read' && cut === 'proof' && call.ref.endsWith('/' + restrictedProof)) return { ...base, status: 'denied' };
      const gaps = cut === 'page' ? ['结果受查看范围限制'] : [];
      const citation = id => ({ ref: view.snapshot + '/' + id, locator: 'part 1', supports: '受理规程' });
      let items = [];
      if (call.op === 'list') items = catalog.map(row => ({ object: row.id, name: row.name, aliases: [], about: row.name }));
      if (call.op === 'search') items = [{ object: controls, content: '受理申请', evidence: [citation(proof)] }];
      if (call.op === 'related') {
        const root = call.objects.includes(controls) ? controls : call.objects[0];
        if (cut === 'unsupported' || cut === 'unavailable') return { ...base, status: cut };
        if (cut === 'partial') {
          return { ...base, status: 'partial', gaps: ['Continuation of selection was lost'],
            items: [{ object: use, via: [root, use], content: '人工受理', evidence: [citation(proof)] }] };
        }
        if (cut !== 'page') items = [{ object: competitor, via: [root, competitor],
          content: '例外决定', evidence: [citation(proof)] }];
      }
      if (call.op === 'read') items = [{ object: call.ref.split('/').at(-1), content: '据原文', evidence: [citation(call.ref.split('/').at(-1))] }];
      if (call.op === 'page' && pages.has(call.object)) {
        const page = pages.get(call.object);
        const withoutTable = cut === 'table' && call.object === competitor;
        const clauses = call.object === competitor ? page.table.clauses :
          page.table.clauses.filter(clause => !clause.ref.includes('/' + competitor + '/'));
        const table = { ...page.table, clauses, count: clauses.length };
        const content = page.id + '\n```kb-clauses\n' + JSON.stringify(table) + '\n```\n';
        items = [{ object: call.object, evidence: [citation(proof)], content: withoutTable ? '受理申请' : content }];
      }
      return { ...base, items, gaps, status: gaps.length ? 'partial' : items.length ? 'ok' : 'no_match' };
    };
    send.binding = () => ({ task: 'intake', at });
    send.visiblePage = () => true;
    const { eventAt: _eventAt, ...legacy } = request();
    const plan = assemble(send)({ ...legacy, v: 'kb.consume/1', goal: '复核人工受理',
      scope: [{ use, state: '包含', owner: '受理人', reason: '实际选用' }],
      changes: cut === 'no change' ? [] : [{ item: controls, joins: [use], kind: '调整', from: '旧处理', to: '新处理' }] });
    const finding = plan.findings.find(row => row.rule?.ref.endsWith('/rule.auth/c1'));
    assert.ok(finding, (cut ?? 'complete') + ' ' + JSON.stringify(plan));
    const expected = cut === 'known conflict' ? ['verify_consent'] :
      !cut || cut === 'no change' ? ['returns', 'verify_consent'] : [];
    assert.deepEqual(finding.dispositions[0].authorized, expected, cut ?? 'complete');
    const competing = plan.findings.find(row => row.rule?.ref.endsWith('/rule.other/c1'));
    if (!cut) assert.equal(competing.applicability, '排除');
    if (cut === 'known conflict') assert.deepEqual(competing.dispositions[0].blocked, ['returns']);
    if (cut === 'unsupported' || cut === 'unavailable' || cut === 'partial') assert.equal(competing, undefined);
  }
});

test('one source assertion can trace two independent results with their own retained witnesses', () => {
  const { rule, records } = material();
  const returns = { id: 'proof.raw-return', type: 'Evidence', name: '返回原文', evidence: [],
    source: 'manual', location: '10', version: 'v1', digest: 'return' };
  const verify = { ...returns, id: 'proof.raw-verify', name: '复核原文', location: '11', digest: 'verify' };
  const clause = rule.claims[0];
  clause.support = { slots: { returns: [[returns.id]], verify_consent: [[verify.id]] } };
  clause.evidence = [returns.id, verify.id];
  records.push(returns, verify);
  const assertion = { meaning: { kind: 'rule', controls, use, scope: 'desk', ...point, when: clause.when, effect: clause.effect } };
  const inspect = () => inspectCoverage(records.map(record => ({ record, path: 'kb/' + record.id + '.md' })));
  assert.equal(inspect().compare(assertion, [returns, verify]).state, 'traced');
  rule.unknown = [limit(['c1'], ['verify_consent'])];
  assert.deepEqual(inspect().compare(assertion, [returns, verify]).differences, ['basis.verify_consent']);
});
