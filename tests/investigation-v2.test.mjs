import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { after } from 'node:test';
import { packageAccess } from '../scripts/package-access.mjs';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-p3-'));
after(() => rmSync(root, { recursive: true, force: true }));
const sha = value => createHash('sha256').update(value).digest('hex');
const imports = async (directory, file) => import(pathToFileURL(join(directory, 'kit', file)).href);
const roles = [];
for (const [name, packageRole] of [['access', packageAccess], ['workspace', packageWorkspace]]) {
  const directory = join(root, name);
  const archive = packageRole(directory);
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', directory]);
  roles.push({ name, directory, ...await imports(directory, 'api/access.mjs') });
}
const { advance } = await imports(roles[0].directory, 'investigation/advance.mjs');

test('a complete empty query reopens only the judgments that depend on its changed membership', () => {
  const step = { item: 'work', input: 'same', revision: 0 };
  const obligations = [
    { id: 'A', claim: 'A', queries: [{ id: 'uses', complete: true }], outcome: 'supported' },
    { id: 'B', claim: 'B', outcome: 'supported' },
    { id: 'C', claim: 'C', predecessors: ['A', 'B'], outcome: 'supported' },
  ];
  const empty = { id: 'uses', value: 'uses', members: [], coverage: 'complete' };
  const state = advance(undefined, { step, obligations, queries: [empty] });
  assert.equal(state.stop, 'complete');
  const restricted = advance(state.checkpoint, {
    step, obligations, queries: [{ ...empty, coverage: 'denied' }],
  });
  assert.deepEqual(restricted.reopened.map(row => row.id), ['A', 'C']);
  assert.equal(restricted.stop, 'limited');
  assert.equal(restricted.checkpoint.judgments.find(row => row.id === 'B').outcome, 'supported');
  const added = advance(state.checkpoint, {
    step, obligations, queries: [{ ...empty, members: [{ id: 'new use', value: 'effect' }] }],
  });
  assert.deepEqual(added.reopened.map(row => row.id), ['A', 'C']);
});

test('parallel action replies retain their intended identity and replay the accepted revisions', () => {
  const step = { item: 'work', input: 'same', revision: 0 };
  const actions = ['left', 'right'].map(id => ({
    id, item: step.item, kind: 'agent', equivalence: id, reason: id,
  }));
  const visible = { step, obligations: [], actions, capabilities: ['agent'] };
  const start = advance(undefined, visible);
  const reply = action => ({ ...step, action, kind: 'suggestion', value: action });
  const a = advance(start.checkpoint, { ...visible, replies: [reply('left')] });
  const b = advance(a.checkpoint, { ...visible, step: a.checkpoint.step, replies: [reply('right'), reply('left')] });
  assert.deepEqual(b.receipts.map(row => [row.state, row.revision]), [['accepted', 2], ['replay', 1]]);
  assert.equal(b.next.length, 0);
  const conflict = advance(b.checkpoint, {
    ...visible, step: b.checkpoint.step, replies: [{ ...reply('left'), value: 'different' }],
  });
  assert.equal(conflict.receipts[0].state, 'competition');
});

function fixture() {
  const use = { save: 'save', open: 'open' };
  const goal = '新增一种绑卡方式';
  const cap = 'binding';
  const group = 'qualification';
  const window = 'special';
  const control = { controls: cap, event: 'submit', stage: 'validation' };
  const make = (id, page, type, kind, point, name = id) => ({
    id, page, name, type, kind, point, revision: 'K1', ref: 'K1/' + id, digest: sha(id),
  });
  const capability = make(cap, cap, 'Capability', 'record', undefined, '绑卡');
  let scenarioNames = {};
  const scenario = id => make(id, id, 'Scenario', 'record', undefined, scenarioNames[id]);
  const known = 'K1/basis.common';
  const special = 'K1/basis.window';
  const approval = 'K1/basis.approval';
  function rule(page, applies, effect, evidence = known, from = '2026-01-01', options = {}) {
    const id = page + '/result';
    const { stage = control.stage, when = { always: true }, modality = 'must', priorities = [] } = options;
    const point = { ...control, stage };
    const member = { ...make(id, page, 'Rule', 'clause', point), digest: sha(JSON.stringify([effect, when, modality])) };
    const clause = { id: 'result', name: page, label: page, kind: 'requirement', scope: 'domain',
      text: '提交时检查' + page, applies_to: applies, effect, evidence: [evidence], when, modality, ...point };
    return { member, clause,
      rule: { ...point, id, scope: 'domain', kind: 'requirement', modality, effect,
        use: applies, when, evidence: [evidence],
        effective: { authority: 'approve.' + page, scope: 'domain', evidence: [approval], from },
      },
      evidence: [evidence], priorities, context: options.context };
  }
  let particular = 'WAIT';
  let snapshot = 'M1';
  let mode = 'full';
  let calls = [];
  let reader = 'reader';
  let proofAt;
  let configure = (_, rows) => ({ rules: rows });
  const read = request => {
    calls.push(request);
    const revision = request.snapshot ?? request.requestedSnapshot ?? snapshot;
    const { op } = request;
    const response = { providerV: 2, requestId: request.requestId, op, target: request.target,
      snapshot: revision, items: [], coverage: { state: 'complete', scope: op }, gaps: [] };
    const limited = items => ({ ...response, items, status: 'partial', coverage: { ...response.coverage, state: 'limited' },
      gaps: ['指定读取不完整'] });
    const common = rule(group, [use.save, use.open].sort(), { returns: 'ELIGIBLE' }, known, '2026-02-20');
    const extra = rule(window, [use.open], { notice: particular }, special, '2026-01-01');
    const { rules, moreUses = [] } = configure(revision, [common, extra]);
    const useIds = [...Object.values(use), ...moreUses];
    const all = [capability, ...useIds.map(scenario), ...rules.map(rule => rule.member)];
    const lookup = id => all.find(item => item.id === id || item.ref === id);
    const origin = 'K1/binding/use/';
    const edges = useIds.map(from => ({ from, to: cap, relation: 'uses', ref: origin + from, evidence: [known] }));
    const associations = rules.flatMap(rule => rule.rule.use.map(to => ({
      from: rule.member.id, to, relation: 'applies_to', ref: rule.member.ref, evidence: [known],
    })));
    if (mode === 'denied') return { ...response, status: 'denied', snapshot: null };
    let items = [];
    if (op === 'open') items = [{ semanticVersion: 'test', readableScope: reader, capabilities:
      ['open', 'search', 'resolve', 'neighbors', 'rulesFor', 'fetch'] }];
    if (op === 'search') {
      assert.equal(request.question, goal);
      items = [{ ...capability, source: 'indexed_content' }];
    }
    if (op === 'resolve') items = request.refs.flatMap(id => lookup(id) ? [{ ...lookup(id), reason: 'ref' }] : []);
    if (op === 'neighbors') {
      items = [...edges, ...associations].filter(edge => edge.relation === request.relation &&
        request.roots.includes(request.direction === 'in' ? edge.to : edge.from));
      if (request.relation === 'uses' && request.direction === 'in' && request.roots.includes(cap)) {
        if (!request.cursor) return { ...response, status: 'ok', items: items.slice(0, 1),
          coverage: { ...response.coverage, state: 'more' }, nextCursor: 'second' };
        items = items.slice(1);
      }
    }
    if (op === 'rulesFor') {
      if (mode === 'mixed') return { ...response, status: 'ok', snapshot: 'M-wrong', items: [common] };
      const applicable = rules.filter(({ rule }) => rule.controls === request.controls && rule.event === request.event &&
        rule.stage === request.stage && (!request.uses || request.uses.some(use => rule.use.includes(use))));
      if (mode === 'partial' && request.uses?.includes(use.open)) return limited(applicable.filter(row => row !== extra));
      items = applicable;
    }
    if (op === 'fetch') {
      const payload = (member, content) => ({ member, evidence: [known], projection: request.projection, ...content });
      if (request.projection === 'record') items = request.refs.map(id => {
        const member = lookup(id);
        assert.ok(member && member.kind !== 'clause');
        return payload(member, { record: { type: member.type, id: member.id, name: member.name, evidence: [known] } });
      });
      if (request.projection === 'clause') items = request.refs.flatMap(ref =>
        rules.filter(rule => rule.member.ref === ref && (mode !== 'partial' || rule !== extra))
          .map(rule => ({ ...rule, projection: 'clause' })));
      if (request.projection === 'evidence') items = request.refs.filter(ref => !(mode === 'partial' || mode === 'proof-missing' || revision === proofAt) || ref !== special)
        .map(ref => ({ ...payload(make(ref.slice(3), ref.slice(3), 'Evidence', 'record'), {
          record: { id: ref.slice(3), type: 'Evidence', name: '原位记录', evidence: [] },
        }), evidence: [] }));
      if (request.refs.length !== items.length) return limited(items);
    }
    return { ...response, status: items.length ? 'ok' : 'no_match', items };
  };
  let binding = { task: 'task', at: '2026-02-09', canAsk: true };
  const send = () => { throw new Error('The v2 request may not read through the v1 transport'); };
  send.binding = () => binding;
  const q = { v: 'kb.consume/2', requestId: 'prepare', target: 'fixture', task: 'task', op: 'prepare', goal,
    scope: [], changes: [] };
  return {
    read, send, q, use, rule, get calls() { return calls; }, set calls(value) { calls = value; },
    get binding() { return binding; }, set binding(value) { binding = value; },
    set mode(value) { mode = value; }, set snapshot(value) { snapshot = value; },
    set particular(value) { particular = value; }, set configure(value) { configure = value; },
    set reader(value) { reader = value; }, set proofAt(value) { proofAt = value; },
    set scenarioNames(value) { scenarioNames = value; },
  };
}

function ask(result) {
  return result.investigation.next.find(action => action.kind === 'question');
}

for (const role of roles) {
  test(role.name + ' discovers isolated rule pages by reverse use, reads the second page, and retains independent evidence', () => {
    const f = fixture();
    const response = role.dispatch(f.q, f.send, f.read);
    assert.equal(response.status, 'partial');
    assert.ok(ask(response));
    assert.equal(response.registration.rules.length, 2);
    assert.ok(f.calls.some(row => row.op === 'neighbors' && row.relation === 'applies_to' && row.roots.includes(f.use.open)));
    assert.ok(f.calls.some(row => row.op === 'neighbors' && row.cursor === 'second'));
    assert.ok(!f.calls.some(row => row.op === 'search' && row.question !== f.q.goal));
    f.mode = 'partial';
    const partial = role.dispatch(f.q, f.send, f.read);
    assert.equal(partial.status, 'partial');
    assert.deepEqual(partial.registration.rules.map(rule => rule.id), ['result']);
    assert.equal(partial.registration.rules[0].ref, 'K1/qualification/result');
    assert.ok(partial.investigation.next.some(action => action.kind === 'agent'));
    f.mode = 'denied';
    const denied = role.dispatch(f.q, f.send, f.read);
    assert.equal(denied.status, 'denied');
    assert.deepEqual(denied.findings, []);
    assert.equal(denied.investigation, undefined);
    f.mode = 'mixed';
    assert.equal(role.dispatch(f.q, f.send, f.read).status, 'version_mismatch');
  });

  test(role.name + ' distinguishes a pending question from display, permits replay, and reopens changed consequences', () => {
    const f = fixture();
    const run = change => role.dispatch({ ...f.q, ...change }, f.send, f.read);
    const first = run();
    f.binding = { ...f.binding, checkpoint: first.investigation.checkpoint };
    const restored = run();
    assert.equal(ask(restored).id, ask(first).id);
    const displayed = { ...ask(first).step, action: ask(first).id, kind: 'displayed', value: 'ui position' };
    f.binding = { ...f.binding, replies: [displayed] };
    const accepted = run();
    assert.equal(ask(accepted), undefined);
    assert.equal(accepted.investigation.receipts[0].state, 'accepted');
    f.binding = { ...f.binding, checkpoint: accepted.investigation.checkpoint };
    assert.equal(run().investigation.receipts[0].state, 'replay');
    f.binding = { ...f.binding, replies: [] };
    f.snapshot = 'M2';
    const equivalent = run();
    assert.equal(ask(equivalent), undefined);
    f.binding = { ...f.binding, checkpoint: equivalent.investigation.checkpoint };
    f.particular = 'REVIEW';
    const late = run({ suggestion: { ...ask(first).step, action: ask(first).id, text: 'Only open', evidence: [] } });
    assert.equal(late.status, 'stale_input');
    assert.ok(ask(late));
    assert.ok(late.registration.scope.every(row => row.state === '待定'));
    f.binding = { ...f.binding, checkpoint: late.investigation.checkpoint };
    const agent = late.investigation.next.find(action => action.kind === 'agent');
    const proposal = run({ suggestion: { ...agent.step, action: agent.id, text: 'Only open', evidence: [] } });
    assert.ok(proposal.findings.some(row => row.suggestion?.disposition === 'requires_verification'));
    assert.ok(proposal.registration.scope.every(row => row.state === '待定'));
  });

  test(role.name + ' checks two formal dates separately and binds a receive result to the actual received copy', async () => {
    const f = fixture();
    const { condition } = await imports(role.directory, 'knowledge/model/semantics.mjs');
    f.binding = { ...f.binding, scope: Object.values(f.use).map(use => ({
      use, state: use === f.use.save ? '包含' : '不包含', owner: '原应用', reason: '本次只保存',
    })) };
    const planned = role.dispatch(f.q, f.send, f.read);
    f.binding = { ...f.binding, registration: planned.registration };
    const base = planned.registration.rules.find(rule => rule.ref === 'K1/qualification/result');
    const statement = {
      id: 'check-one', ref: base.ref, where: '设计/保存', use: f.use.save, purpose: 'requirement',
      conditions: condition({ ...base, use: base.applies_to }), disposition: 'use', reason: '依已核条款记录',
      results: [{ slot: 'returns', value: 'ELIGIBLE', basis: [base.ref] }],
    };
    const { rules: _, ...registration } = planned.registration;
    const content = JSON.stringify({ ...registration, statements: [statement], body: '实际设计需要复读' });
    const actual = { revision: 'draft-3', purpose: 'requirement', content };
    const actualBinding = { revision: actual.revision, digest: sha(content), author: 'writer', where: '稿件第一页' };
    f.binding = { ...f.binding, canReview: true, actuals: [{ ...actualBinding, stage: 'artifact' }],
      formal: [{ id: statement.id, use: f.use.save, purpose: 'acceptance', at: '2026-02-09' },
        { id: statement.id, use: f.use.save, purpose: 'activation', at: '2026-03-01' }],
    };
    const verify = () => role.dispatch({ ...f.q, actual, op: 'verify', stage: 'artifact' }, f.send, f.read);
    const waiting = verify();
    assert.ok(waiting.investigation.next.some(action => action.kind === 'review'));
    assert.equal(waiting.check.purposes.find(row => row.purpose === 'activation').state, 'limited');
    f.binding = { ...f.binding, review: { revision: actual.revision, digest: sha(content), reviewer: 'second-reader',
      items: [{ ref: statement.ref, where: statement.where, reason: '与结构一致', contrast: '值变化时重核', result: 'consistent' }],
    } };
    const verified = verify();
    assert.equal(verified.check.purposes.find(row => row.purpose === 'activation').state, 'supported');
    assert.equal(verified.check.purposes.find(row => row.purpose === 'acceptance').state, 'limited');
    assert.equal(verified.check.usable, false);
    const changedContent = content.replace('ELIGIBLE', 'UNVERIFIED');
    const overwritten = role.dispatch({ ...f.q, actual: { ...actual, content: changedContent },
      op: 'verify', stage: 'artifact' }, f.send, f.read);
    assert.equal(overwritten.check.observed, undefined);
    assert.equal(overwritten.check.purposes.find(row => row.purpose === 'activation').state, 'contrary');
    const receive = () => role.dispatch({ ...f.q, actual, op: 'receive' }, f.send, f.read);
    const missing = receive();
    assert.equal(missing.check.observed, undefined);
    assert.ok(missing.investigation.next.some(action => action.kind === 'receive'));
    f.binding = { ...f.binding, actuals: [...f.binding.actuals, { ...actualBinding, stage: 'receive' }] };
    const arrived = receive();
    assert.equal(arrived.check.observed.stage, 'receive');
    assert.equal(arrived.check.observed.digest, sha(content));
  });
  function planArtifact(f, included) {
    f.binding = { ...f.binding, at: '2026-03-01', scope: Object.values(f.use).map(use => ({
      use, state: use === included ? '包含' : '不包含', owner: '原应用', reason: '本次用途已确认',
    })) };
    const result = role.dispatch(f.q, f.send, f.read);
    f.binding = { ...f.binding, registration: result.registration };
    return result;
  }

  async function artifactWriter(f, plan, use) {
    const { condition, normalizeEffect } = await imports(role.directory, 'knowledge/model/semantics.mjs');
    const { rules, ...registration } = plan.registration;
    const statement = (id, patch = {}) => {
      const rule = rules.find(row => row.ref === 'K1/' + id + '/result');
      assert.ok(rule, id);
      return { id, use, ref: rule.ref, where: '设计/' + id, purpose: 'requirement', reason: '已核对规则',
        conditions: condition({ ...rule, use: rule.applies_to }), modality: rule.modality, disposition: 'use',
        premises: rule.context?.premises.map(item => item.ref),
        results: Object.entries(normalizeEffect(rule.effect, true)).map(([slot, value]) => ({ slot, value, basis: [rule.ref] })),
        ...patch };
    };
    const run = (statements, { items = [], op = 'verify', values } = {}) => {
      const stage = op === 'receive' ? 'receive' : 'artifact';
      const content = JSON.stringify({ ...registration, statements, items });
      const actual = { revision: 'copy', content, purpose: 'requirement' };
      f.binding = { ...f.binding, actuals: [{ stage, revision: actual.revision, digest: sha(content), where: '正式副本' }] };
      return role.dispatch({ ...f.q, actual, op, ...op === 'receive' ? {} : { stage }, values }, f.send, f.read);
    };
    return { statement, run };
  }

  test(role.name + ' qualifies the affected point when a complete rule list lacks evidence and checks withheld or new items', async () => {
    const f = fixture();
    const premise = { id: 'signed', ref: 'K1/independent/signed', text: '签名登记已核对', evidence: ['K1/basis.common'] };
    const independent = f.rule('independent', [f.use.open], { code: 'COMPLETE' }, undefined, undefined,
      { stage: 'separate', context: { premises: [premise], unknown: [] } });
    f.configure = (_, rows) => ({ rules: [...rows, independent] });
    const plan = planArtifact(f, f.use.open);
    const { statement, run } = await artifactWriter(f, plan, f.use.open);
    const claims = [statement('qualification'), statement('independent')];
    const unaudited = { id: 'unsupported', topic: '候选事项', disposition: 'use', scope: f.use.open,
      clauses: ['K1/unknown/result'], basis: 'K1/unknown/basis', version: 'K1', reason: '新增采用',
      unresolved: [], options: [], owner: '原应用', affects: [] };
    f.mode = 'proof-missing';
    const partial = run(claims);
    assert.equal(partial.check.usable, false);
    assert.equal(partial.check.purposes.find(row => row.id === 'qualification').state, 'limited');
    assert.equal(partial.check.purposes.find(row => row.id === 'independent').state, 'supported');
    assert.equal(partial.check.lost.length, 0);
    assert.ok(partial.check.limited.some(reason => reason.includes('原登记')));
    assert.deepEqual(partial.registration.rules.find(row => row.ref.includes('independent')).context.premises, [premise]);
    const bare = run([claims[0], { ...claims[1], premises: undefined }]);
    assert.ok(bare.check.changed.some(row => row.where === claims[1].where));
    independent.context.unknown.push('仍缺一次独立核证');
    const uncertain = run(claims);
    assert.equal(uncertain.check.purposes.find(row => row.id === 'independent').state, 'limited');
    assert.deepEqual(uncertain.registration.rules.find(row => row.ref.includes('independent')).context.unknown, ['仍缺一次独立核证']);
    independent.context.unknown.length = 0;
    const extra = run(claims, { items: [unaudited] });
    assert.ok(extra.check.extra.some(row => row.where === unaudited.id));
    assert.equal(extra.check.usable, false);
    f.mode = 'full';
    f.snapshot = 'M2';
    f.proofAt = 'M1';
    const received = run(claims, { op: 'receive' });
    assert.equal(received.check.usable, false);
    assert.ok(received.check.limited.some(reason => reason.includes('原版读取')));
  });

  test(role.name + ' checks known exclusions, per-slot coverage, and the declared strength of formal outcomes', async () => {
    const f = fixture();
    const save = f.use.save;
    const priority = { id: 'winner', over: 'qualification/result', under: 'old/result', scope: 'domain', from: '2026-01-01',
      when: { always: true }, slots: ['returns'], evidence: ['K1/basis.approval'], verified: true };
    f.configure = (_, [common]) => ({ rules: [common,
      f.rule('outside', [save], { code: 'HIGH' }, undefined, undefined, { when: { risk: 'HIGH' } }),
      f.rule('old', [save], { returns: 'WAIT', audit: true }, undefined, undefined, { priorities: [priority] }),
      f.rule('forbidden', [save], { request: true }, undefined, undefined, { modality: 'must_not' }),
      f.rule('permitted', [save], { notify: true }, undefined, undefined, { modality: 'may' }),
    ] });
    const plan = planArtifact(f, save);
    const { statement, run } = await artifactWriter(f, plan, save);
    const normal = { values: { risk: 'NORMAL' } };
    const outside = statement('outside', { disposition: 'exclude', results: [] });
    const old = statement('old');
    old.results.find(result => result.slot === 'returns').disposition = 'covered';
    const claims = [statement('qualification'), outside, old, statement('forbidden'), statement('permitted')];
    const confirmed = run(claims, normal);
    assert.equal(confirmed.check.usable, true, JSON.stringify(confirmed.check));
    assert.equal(confirmed.check.switched.length, 0);
    assert.equal(confirmed.check.purposes.find(row => row.id === 'old' && row.slot === 'returns').state, 'covered');
    assert.equal(confirmed.check.purposes.find(row => row.id === 'old' && row.slot === 'audit').state, 'supported');
    assert.ok(run(claims).check.switched.some(row => row.where === outside.where));
    const wrong = run(claims.map(row => ({ ...row, ...row.id === 'old' ? { disposition: 'exclude', results: [] } : {},
      ...['forbidden', 'permitted'].includes(row.id) ? { modality: 'must' } : {} })), normal);
    assert.equal(wrong.check.usable, false);
    assert.ok(wrong.check.switched.some(row => row.where === old.where));
    for (const id of ['forbidden', 'permitted']) assert.equal(wrong.check.purposes.find(row => row.id === id).state, 'contrary');
  });

  test(role.name + ' distinguishes equivalent receipt, new rule, new use, and a withdrawn judgment on receipt and resume', async () => {
    const f = fixture();
    const { save, open } = f.use;
    let next = 'equivalent';
    f.configure = (snapshot, [common, extra]) => {
      if (snapshot === 'M1' || next === 'equivalent') return { rules: [common, extra] };
      if (next === 'new-rule') return { rules: [common, extra, f.rule('incoming', [save], { notice: 'REVIEW' })] };
      if (next === 'new-use') return { rules: [common, extra], moreUses: ['dependent'] };
      assert.equal(next, 'withdrawal');
      return { rules: [common] };
    };
    const plan = planArtifact(f, save);
    const { statement, run } = await artifactWriter(f, plan, save);
    const claims = [statement('qualification')];
    f.snapshot = 'M2';
    const receive = () => run(claims, { op: 'receive' });
    assert.equal(receive().check.usable, true);
    for (const [variant, subject] of [['new-rule', 'incoming/result'], ['new-use', 'dependent'], ['withdrawal', 'special/result']]) {
      next = variant;
      const checked = receive();
      assert.equal(checked.check.usable, false);
      assert.ok(checked.check.reopen.some(row => row.where.endsWith(subject)), JSON.stringify(checked.check));
    }
    f.binding = { ...f.binding, checkpoint: plan.investigation.checkpoint };
    const resumed = role.dispatch(f.q, f.send, f.read);
    assert.deepEqual(resumed.investigation.removed, ['special/result']);
    assert.ok(resumed.registration.scope.some(row => row.use === open));
  });

  test(role.name + ' resumes from the last complete judgment across a limited read', () => {
    const f = fixture();
    const run = () => role.dispatch(f.q, f.send, f.read);
    const checkpoint = run().investigation.checkpoint;
    const tracked = 'special/result';
    assert.ok(checkpoint.judgments.some(row => row.id === tracked));
    f.snapshot = 'M2';
    for (const outcome of ['withdrawn', 'unchanged', 'changed', 'new reader']) {
      f.reader = 'reader';
      f.particular = 'WAIT';
      f.binding = { ...f.binding, checkpoint };
      f.configure = (_, rules) => ({ rules: ['withdrawn', 'new reader'].includes(outcome) ? rules.slice(0, 1) : rules });
      f.mode = 'partial';
      const limited = run();
      assert.equal(limited.status, 'partial');
      assert.deepEqual(limited.investigation.removed, []);
      assert.ok(!limited.registration.rules.some(row => row.ref.endsWith(tracked)));
      f.binding = { ...f.binding, checkpoint: limited.investigation.checkpoint };
      f.mode = 'full';
      if (outcome === 'changed') f.particular = 'REVIEW';
      if (outcome === 'new reader') f.reader = 'new reader';
      const restored = run();
      if (outcome === 'withdrawn') assert.deepEqual(restored.investigation.removed, [tracked]);
      else assert.deepEqual(restored.investigation.removed, []);
      if (outcome === 'unchanged') assert.deepEqual(restored.investigation.reopened, []);
      if (outcome === 'changed') assert.ok(restored.investigation.reopened.some(row => row.id === tracked));
      if (outcome === 'new reader') assert.ok(!JSON.stringify(restored).includes(tracked));
    }
    const anonymous = role.dispatch({ ...f.q, task: undefined }, f.send, f.read);
    assert.equal(anonymous.investigation.checkpoint, undefined);
  });

  test(role.name + ' accepts display across an equivalent manifest and a choice alongside the real scope update', () => {
    const f = fixture();
    const run = extra => role.dispatch({ ...f.q, ...extra }, f.send, f.read);
    f.scenarioNames = { [f.use.save]: '业务处理', [f.use.open]: '业务处理' };
    const first = run();
    const intent = ask(first);
    assert.ok(intent.reason.includes('业务处理（' + f.use.save + '）'));
    assert.ok(intent.reason.includes('业务处理（' + f.use.open + '）'));
    f.scenarioNames = { [f.use.save]: '只保留当前信息', [f.use.open]: '随后启用服务' };
    const reply = (kind, value) => ({ ...intent.step, action: intent.id, kind, value });
    const displayed = reply('displayed', 'actual display');
    f.snapshot = 'M2';
    f.binding = { ...f.binding, checkpoint: first.investigation.checkpoint, replies: [displayed] };
    const seen = run({ progress: first.progress });
    assert.equal(seen.investigation.receipts[0].state, 'accepted');
    assert.notEqual(seen.status, 'stale_input');
    assert.equal(ask(seen), undefined);
    const chosen = reply('choice', 'save only');
    const scope = seen.registration.scope.map(row => ({ ...row, state: row.use === f.use.save ? '包含' : '不包含' }));
    f.binding = { ...f.binding, checkpoint: seen.investigation.checkpoint, replies: [chosen], scope };
    const accepted = run({ progress: seen.progress });
    assert.notEqual(accepted.status, 'stale_input');
    assert.deepEqual(accepted.registration.scope, scope);
    assert.equal(accepted.investigation.receipts[0].state, 'accepted');
    f.binding = { ...f.binding, checkpoint: accepted.investigation.checkpoint };
    assert.deepEqual(run().investigation.receipts[0], { ...accepted.investigation.receipts[0], state: 'replay' });
  });

  test(role.name + ' retains observed display across partial reads or missing capability and isolates a new reader', () => {
    const f = fixture();
    const run = () => role.dispatch(f.q, f.send, f.read);
    const first = run();
    const intent = ask(first);
    f.binding = { ...f.binding, checkpoint: first.investigation.checkpoint,
      replies: [{ ...intent.step, action: intent.id, kind: 'displayed', value: 'original reader' }] };
    const shown = run();
    assert.equal(shown.investigation.receipts[0].state, 'accepted');
    f.binding = { ...f.binding, checkpoint: shown.investigation.checkpoint, replies: [] };
    f.mode = 'partial';
    const partial = run();
    assert.equal(ask(partial), undefined);
    f.mode = 'full';
    f.binding = { ...f.binding, checkpoint: partial.investigation.checkpoint, canAsk: false };
    const noCapability = run();
    assert.equal(ask(noCapability), undefined);
    f.binding = { ...f.binding, checkpoint: noCapability.investigation.checkpoint, canAsk: true };
    const restored = run();
    assert.equal(ask(restored), undefined);
    f.reader = 'another reader';
    f.binding = { ...f.binding, checkpoint: restored.investigation.checkpoint };
    const other = run();
    assert.ok(ask(other));
    assert.equal(other.investigation.checkpoint.events.length, 0);
    assert.deepEqual(other.investigation.removed, []);
  });
}
