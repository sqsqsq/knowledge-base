import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bindingAcceptance } from './cases.mjs';
import { routeIdentity } from './managed-routing.mjs';

const { names: bindingNames, scope, point, when, effect, priorStates, approvalWindow } = bindingAcceptance;
const names = { ...bindingNames, application: '开通申请' };
const identity = key => ({ namespace: 'public-binding', key, period: '1' });
const callSites = { save: /this\.request\('cards', 'bind'/, open: /send\('cards', 'bind'/ };

export function independentCoverage(identifier, formalPoint = {}) {
  const id = name => identifier(identity(name), []);
  const question = { root: id('bind'), relation: 'uses', direction: 'in' };
  return {
    sourceCoverageV: 1,
    authorize: () => true,
    interpret(frame) {
      const findings = [];
      for (const [use, pattern] of Object.entries(callSites)) {
        const witness = frame.anchors.flatMap(anchor => anchor.path === 'portal.mjs' ? anchor.rows
          .filter(row => row.kind === 'use' && row.entry?.split('.').at(-1) === use)
          .flatMap(row => row.evidence.filter(ref => pattern.test(frame.read(ref) ?? ''))
            .map(ref => ({ anchor: anchor.id, ref }))) : []);
        assert.ok(witness.length, `No pinned source witness for ${use}`);
        const { anchor, ref } = witness[0];
        findings.push({ anchor, reason: use, evidence: [ref], question,
          meaning: { kind: 'relation', relation: 'uses', from: id(use), to: id('bind') } });
      }
      const dispatch = frame.anchors.find(anchor => anchor.local.some(row =>
        row.fact.kind === 'message' && row.fact.name === 'grant.requested'));
      assert.ok(dispatch, 'No pinned outbox witness');
      const proof = dispatch.evidence.find(ref => frame.read(ref)?.includes('state.outbox.push'));
      assert.ok(proof, 'No outbox write in the pinned text');
      // The evaluator supplies the reviewed business meaning. Only the handles and current bytes come from W.
      findings.push({ anchor: dispatch.id, reason: 'conditional-request', evidence: [proof], question,
        meaning: { kind: 'rule', controls: id('application'), use: id('open'), event: 'open', scope, ...formalPoint,
          state: priorStates, when, effect } });
      return findings;
    },
  };
}

function readLocalBranch({ registry, wrapper, configuration, portal }) {
  const handler = /\[\['pay', 'enroll'\], \(\{ linkId, caseId \}\) => \{([\s\S]+?)\n\s*\}\],/.exec(registry.content);
  assert.ok(handler, 'The pinned registration does not identify a local handler');
  assert.match(portal.content, /send\('pay', 'enroll', \{ linkId: saved\.id, caseId, channel \}\)/);
  const channelCheck = /body\.channel === '([^']+)' && settings\.grayPartner/.exec(wrapper.content);
  assert.ok(channelCheck);
  const settings = JSON.parse(configuration.content);
  assert.equal(settings.grayPartner, false);
  const bindingCheck = /if \(state\.bindings\[linkId\] !== '([^']+)'\) return 'BINDING_REQUIRED'/.exec(handler[1]);
  assert.ok(bindingCheck);
  assert.match(handler[1], /if \(state\.reusable\.includes\(linkId\)\) \{[^}]+return 'OPEN';\s+\}/);
  const condition = { grayPartner: settings.grayPartner ? 'on' : 'off', channel: channelCheck[1], binding: bindingCheck[1], policy: 'NEW' };
  const outcome = /state\.cases\[caseId\] = '(\w+)';\s+state\.outbox\.push\(\{ type: '([^']+)', linkId, caseId \}\);\s+return '(\w+)';\s*$/.exec(handler[1]);
  assert.ok(outcome, 'The state, message and return must occur together in the pinned local handler');
  const [, state, sends, returns] = outcome;
  const returnOffset = handler.index + handler[0].indexOf(handler[1]) + outcome.index + outcome[0].lastIndexOf('return ');
  const line = registry.content.slice(0, returnOffset).split(/\r?\n/).length;
  const states = [...new Set([...registry.content.matchAll(/state\.cases\[caseId\] = '(\w+)'/g)].map(match => match[1]))];
  const rawEvidence = [registry.evidence, wrapper.evidence, configuration.evidence, portal.evidence];
  const read = (id, kind, fields, evidence = rawEvidence) => ({ id, kind, by: 'read', ...fields, evidence });
  const event = 'open';
  const controls = 'application';
  const exit = 'local-open-outcome';
  return {
    rawEvidence, controls, event, exit, state: ['NONE', ...states], when: condition, effect: { state, returns, sends: [sends] },
    inventory: [
      read('local-application-states', 'state', { owner: controls, values: states }, [registry.evidence]),
      read('local-open', 'event', { name: event, on: controls,
        conditions: Object.fromEntries(Object.entries(condition).map(([key, value]) => [key, { named: [value] }])) }),
      read('local-request-message', 'message', { name: sends, way: '发送', keys: ['linkId', 'caseId'] }, [registry.evidence]),
      read(exit, 'exit', { entry: event, line, returns, did: [`${controls}=${state}`, `send ${sends}`] }, [registry.evidence]),
    ],
  };
}

export async function adoptBinding({ w, k, git, task, used, managed, ports, load, sourceCoverage }) {
  const { identifier } = await load(w, 'knowledge/identity');
  const { renderRecord } = await load(w, 'knowledge/format');
  const { loadPages } = await load(w, 'access/pages');
  const { storedEvidence } = await load(w, 'knowledge/merge');
  const evaluator = independentCoverage(identifier);
  const assess = extra => sourceCoverage(w, task.task, extra ? independentCoverage(identifier, extra) : evaluator, ports);
  const check = (report, reason) => report.items.find(row => row.assertion.reason === reason);
  const { item } = used.pin;
  assert.equal(used.baseline.groups.find(group => group.identity.output === routeIdentity.output).value, 'pay');
  const read = (source, path) => managed.run(['read', task.task, '--item', item, '--source', source, '--path', path, '--independent']);
  const portal = await read('code', 'portal.mjs');
  const registry = await read('code', 'registry.mjs');
  const wrapper = await read('code', 'f2.mjs');
  const configuration = await read('configuration', 'settings.json');
  const local = readLocalBranch({ registry, wrapper, configuration, portal });
  assert.deepEqual(local.effect, effect);
  assert.deepEqual(new Set(local.state), new Set(priorStates));
  assert.deepEqual(local.when, when);
  const baseline = assess();
  assert.equal(baseline.formal, null);
  assert.equal(check(baseline, 'open').firstDifference, 'candidate');
  const evidence = key => check(baseline, key).assertion.evidence;
  const about = (subject, proof) => ({ kind: 'implementation', scope, subject, text: names[subject] ?? '条件下的本地开通', evidence: proof });
  const objects = Object.entries(names).map(([subject, name]) => ({
    ...about(subject, evidence(subject === 'application' ? 'conditional-request' : subject === 'open' ? 'open' : 'save')),
    form: 'object', detail: { type: ({ bind: 'Capability', application: 'BusinessObject' })[subject] ?? 'Scenario',
      name, identity: identity(subject) },
  }));
  const link = from => ({ ...about(from, evidence(from)), form: 'link', detail: { rel: 'uses', to: 'bind' } });
  const observation = { ...about('open', evidence('conditional-request')), form: 'field',
    detail: { name: '本地授权请求观察', value: 'grant.requested.v1' } };
  const branchProof = [...new Set([...local.rawEvidence, ...evidence('conditional-request')])];
  const rule = { ...about('本地开通', branchProof), form: 'rule', detail: {
    controls: local.controls, applies_to: ['open'], branches: [{ id: 'local', exit: local.exit, event: local.event,
      state: local.state, when: local.when, effect: local.effect, evidence: branchProof }],
  } };
  const uses = [{ receipt: used.revision, output: routeIdentity }];
  const submit = (step, claims, inventory) => managed.run(['submit', task.task, '--item', step.item, '--file', '-'], JSON.stringify({
    workspace: task.workspace, task: task.task, item: step.item, input: step.input, revision: step.revision, claims, inventory,
    conventionUses: uses,
  }));
  const partial = [...objects, link('save'), observation];
  const full = [...partial, link('open'), rule];
  const first = await submit({ item, input: configuration.input, revision: configuration.revision }, partial);
  assert.ok(first.revision > configuration.revision);
  const missingUse = assess();
  assert.equal(check(missingUse, 'save').candidate.state, 'traced', JSON.stringify(check(missingUse, 'save')));
  assert.equal(check(missingUse, 'open').firstDifference, 'candidate');
  assert.equal(check(missingUse, 'conditional-request').candidate.state, 'description_only');

  const completed = await submit(first.next, full, local.inventory);
  const compared = assess();
  assert.equal(check(compared, 'open').candidate.state, 'traced');
  assert.equal(check(compared, 'conditional-request').candidate.state, 'traced', JSON.stringify(check(compared, 'conditional-request')));
  const review = await managed.run(['review', task.task, '--summary']);
  const superseded = await managed.run(['prepare', task.task]);
  const originalPatch = readFileSync(join(w, superseded.patch));
  await submit(completed.next, full, local.inventory);
  await assert.rejects(managed.beforeMerge(task.task, superseded.key), { result: 'stale_input' });
  const prepared = await managed.run(['prepare', task.task]);
  assert.equal(prepared.result, 'prepared', JSON.stringify(prepared));
  assert.notEqual(prepared.key, superseded.key);
  assert.deepEqual(readFileSync(join(w, prepared.patch)), originalPatch);
  assert.deepEqual(prepared.conventionUses.map(({ receipt, output }) => ({ receipt, output })), uses);
  const preparedRule = prepared.changes.added.find(row => row.after.type === 'BusinessRule');
  assert.ok(preparedRule && preparedRule.after.claims.length === 1);
  assert.equal(prepared.coverage.checks.find(row => row.id === check(compared, 'conditional-request').id).candidate, 'traced');
  const merge = await managed.beforeMerge(task.task, prepared.key);
  assert.equal(merge.patch, prepared.patch);
  // Adopt only the evidenced local branch and two witnessed uses. Other exits stay in W review.
  const reviewed = ['save', 'open', 'conditional-request'];
  assert.ok(reviewed.every(reason => check(compared, reason).candidate.state === 'traced'));
  git('apply', '--check', join(w, prepared.patch));
  git('apply', join(w, prepared.patch));
  function commit(message) {
    git('add', '--', 'kb');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  const adopted = commit('Review source-scoped observations');
  await assert.rejects(managed.beforeMerge(task.task, prepared.key), { result: 'stale_input' });
  const view = assess();
  assert.equal(view.formal.revision, adopted);
  assert.ok(reviewed.every(reason => check(view, reason).formal.state === 'traced'));
  const pages = loadPages({ root: k, commit: adopted });
  const ids = Object.fromEntries(Object.keys(names).map(name => [name, identifier(identity(name), [])]));
  const open = pages.find(page => page.record.id === ids.open);
  const rulePage = pages.find(page => page.record.id === preparedRule.id);
  const [original] = rulePage.record.claims;
  assert.deepEqual(original, JSON.parse(JSON.stringify(preparedRule.after.claims[0])));
  assert.equal(original.kind, 'implementation');
  assert.equal(original.approval, undefined);
  assert.equal(rulePage.record.controls, ids.application);
  const originalLocation = task.locations.find(row => row.id === evidence('conditional-request')[0]);
  const sourceProof = storedEvidence(originalLocation).id;
  assert.ok(pages.some(page => page.record.id === sourceProof));
  const write = (path, record) => writeFileSync(join(k, path), renderRecord(record));
  write(open.path, { ...open.record, links: [] });
  commit('Acceptance fault: K omits the open use');
  const noUse = assess();
  assert.equal(check(noUse, 'open').firstDifference, 'formal');
  assert.equal(check(noUse, 'save').formal.state, 'traced');
  write(open.path, open.record);
  const path = rulePage.path;
  const clause = rulePage.record;
  write(path, { ...clause, claims: [{ ...original, effect: { ...original.effect, sends: [] } }] });
  commit('Acceptance fault: same return without the request');
  const noEffect = check(assess(), 'conditional-request');
  assert.deepEqual(noEffect.formal.differences, ['effect.sends']);
  assert.equal(noEffect.firstDifference, 'formal');

  // The suite supplies its point metadata. Structured form keeps the W condition, state change and effect.
  const modeled = { ...clause, ...point, format: 'kb.record/2', claims: [
    { ...original, effect: { ...original.effect, state: { set: original.effect.state } } },
  ] };
  write(path, modeled);
  const suiteBinding = commit('Bind the suite checkpoint to the prepared implementation observation');
  const boundPage = loadPages({ root: k, commit: suiteBinding }).find(page => page.record.id === clause.id);
  const [boundClaim] = boundPage.record.claims;
  assert.equal(boundClaim.kind, 'implementation');
  assert.equal(boundClaim.approval, undefined);
  const approval = 'decision.local-enrollment';
  const approvalProof = 'proof.local-approval';
  const ruleId = clause.id + '/' + original.id + '@1';
  write('kb/' + approvalProof + '.md', { id: approvalProof, type: 'Evidence',
    name: '合成评审记录', location: '试验授权登记/本地开通', evidence: [] });
  write('kb/' + approval + '.md', { id: approval, type: 'Decision', name: '批准有前提的开通结果',
    status: 'approved', authority: '合成评审责任方', scope, applies_to: [ids.open], ...approvalWindow,
    authorizes: [ruleId], slots: ['returns', 'sends', 'state'], evidence: [approvalProof] });
  write(path, { ...boundPage.record, claims: [{ ...boundClaim, rev: 1, kind: 'requirement', valid: approvalWindow,
    approval: { authority: approval, scope, from: approvalWindow.from } }] });
  const approved = commit('Restore witnessed action and approve the bounded formal requirement');
  assert.equal(check(assess(point), 'conditional-request').formal.state, 'traced');
  return { ids, ruleId, approved, proof: sourceProof, observedCandidate: { revision: adopted, suiteBinding, rule: preparedRule.id,
    clause: original.id, witnesses: original.evidence.length }, review: review.result, reviewGaps: prepared.gaps ?? [],
    firstDifferences: [check(missingUse, 'open'), check(noUse, 'open'), noEffect].map(row => ({
      reason: row.assertion.reason, stage: row.firstDifference, differences: row[row.firstDifference].differences,
    })),
  };
}
