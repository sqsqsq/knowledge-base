import assert from 'node:assert/strict';
import { storage } from './convention-collaboration.mjs';

const evidence = (id, origin) => ({
  id, origin, route: 'native', at: { source: origin, snapshot: 'frozen', path: origin + '.txt', version: '1', digest: origin },
});
const seen = value => ({ state: 'known', value, evidence: ['source'] });
const identity = output => ({ family: 'synthetic-router', role: 'selection', output });
const literal = value => ({ from: 'literal', value });
const field = name => ({ from: 'field', name });
const copy = input => ({ op: 'copy', input });
const scope = [{ lane: { kind: 'irrelevant' } }];
const rule = (output, operation, condition = scope) => ({ conventionV: 1, identity: identity(output), operation, scope: condition });

export const declared = rule('declared', copy(field('service')));
export const direct = rule('effective', copy(field('service')), [{ lane: { kind: 'members', values: ['ordinary'] } }]);
export const redirected = target => rule('effective', {
  op: 'select', cases: [{ when: [{ input: { from: 'context', name: 'lane' }, values: ['pilot'] }], value: literal(target) }],
  otherwise: field('service'),
});
export const guidance = {
  question: 'Where is the selection declared?', scope, materials: ['route declaration'], counterexamples: ['unconfigured lane'],
};

export const runtime = { assembly: 'synthetic-assembly', processing: 'synthetic-processing' };
export const frame = (lane, task = 'probe') => ({
  task, site: 'dispatch', unit: 'router', processing: runtime.processing,
  fields: { service: seen('local') }, context: { lane: seen(lane) }, tables: {},
  evidence: [evidence('source', 'observed-runtime')],
});

function sample(lane, effective, processing = runtime.processing) {
  return {
    id: lane, frame: { ...frame(lane), processing },
    checks: [['declared', 'local'], ['effective', effective]].map(([output, value]) =>
      ({ id: output, identity: identity(output), expected: { state: 'value', value }, evidence: ['criterion'] })),
  };
}

const policy = {
  target: 'synthetic-target', scope: 'pilot-installations', authorization: 'grant-1',
  evaluator: 'independent-deployment', criteria: 'routing-criteria', samples: 'ordinary-sealed',
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stale = () => Object.assign(new Error('installation changed before commit'), { result: 'stale_input' });

export function installationFixture(path, api, environment = runtime) {
  const db = storage(path);
  if (!db.get('head')) {
    db.put('head', { revision: '0', active: null });
    db.put('policy', policy);
    db.put('runtime', environment);
    db.put('limits', { rules: [], guidance: [], retired: [] });
    db.put('cases', [sample('ordinary', 'local', environment.processing)]);
  }
  const material = artifact => {
    const limits = db.get('limits');
    return {
      artifact,
      rules: Object.fromEntries(artifact.composition.rules.map(api.conventionRevision)
        .filter(ref => !limits.rules.includes(ref)).map(ref => [ref, ['source']])),
      guidance: artifact.composition.guidance.map(api.conventionGuidanceRevision).filter(ref => !limits.guidance.includes(ref)),
    };
  };
  function installed(pin, observing = false) {
    const release = db.get('installed:' + pin);
    if (!release || !observing && (!db.get('seen-load:' + pin) || db.get('limits').retired.includes(pin))) return;
    return { ...material(release.artifact), release: pin };
  }
  function observeLoad(pin) {
    db.put('observed-load', pin);
    if (pin) db.put('seen-load:' + pin, true);
  }
  function staged(ref) {
    const artifact = db.get('staged:' + ref);
    if (!artifact || db.get('limits').retired.some(id => db.get('installed:' + id)?.artifact.reference === ref)) return;
    return material(artifact);
  }
  const collaboration = {
    collaborationV: 1,
    qualification(revision) {
      const record = db.get('qualification:' + revision);
      if (record) return { ...record, policy: { ...record.policy, authorization: db.get('policy').authorization } };
    },
  };
  function independent(domain, frozen) {
    const prefix = 'trial:' + domain + ':';
    return {
      collaborationV: 1,
      frozen,
      basis(selected) {
        return { evidence: [], references: Object.fromEntries(selected.rules.map(rule => [api.conventionRevision(rule), ['source']])) };
      },
      receipt(id) {
        const row = db.get(prefix + id);
        if (row && same(row.report.binding.policy, frozen().policy)) return row.receipt;
      },
      record(request, report) {
        const receipt = { trial: request.id, reference: prefix + request.id, verdict: report.verdict };
        db.put(prefix + request.id, { receipt, report });
        return receipt;
      },
    };
  }
  const frozen = (policy, cases) => ({ policy, cases, criterionEvidence: [evidence('criterion', 'independent-routing-table')] });
  const evaluator = independent('deployment', () => frozen(db.get('policy'), db.get('cases')));
  const port = {
    installationV: 1,
    read(pin) {
      if (db.get('offline')) return;
      const head = db.get('head');
      const selected = pin === undefined ? installed(db.get('observed-load'), true) :
        head.active ? installed(pin) : undefined;
      return { head, selected, policy: db.get('policy'), runtime: db.get('runtime') };
    },
    staged,
    approval: id => db.get('approval:' + id),
    receipt: id => db.get('receipt:' + id),
    commit(change) {
      const { approval, effect, proof } = change;
      const receipt = db.transaction(() => {
        const prior = port.receipt(approval.id);
        if (prior) return prior;
        const head = db.get('head');
        const current = db.get('policy');
        if (db.get('offline') || !same(approval, port.approval(approval.id)) || !same(approval.expected, head) ||
            approval.target !== current.target || approval.scope !== current.scope ||
            approval.authorization !== current.authorization) throw stale();
        const limits = db.get('limits');
        const after = { revision: String(Number(head.revision) + 1), active: head.active };
        if (effect.kind === 'activate' || effect.kind === 'recover') {
          const release = effect.release;
          const actual = effect.kind === 'activate' ? staged(approval.artifact) : installed(approval.fallback);
          const approved = collaboration.qualification(release.formal);
          if (!actual || !approved || !same(approved.binding.policy, approved.policy) || !same(proof.merge, approved.merge) ||
              proof.binding.base !== head.revision || !same(proof.binding.policy, current) ||
              !same(proof.evaluation, evaluator.receipt(proof.evaluation.trial)) || proof.evaluation.verdict !== 'supported' ||
              !same(api.conventionRelease(current, actual.artifact), release) || !same(db.get('runtime'), {
                assembly: actual.artifact.composition.assembly, processing: actual.artifact.composition.processing,
              }) || proof.binding.candidate !== release.combination ||
              actual.artifact.composition.rules.some(rule => !actual.rules[api.conventionRevision(rule)]) ||
              actual.artifact.composition.guidance.some(guide => !actual.guidance.includes(api.conventionGuidanceRevision(guide)))) throw stale();
          db.put('installed:' + release.id, { artifact: actual.artifact });
          after.active = release.id;
          if (effect.kind === 'recover') limits.retired.push(head.active);
        } else if (effect.kind === 'limit') {
          limits.rules.push(...effect.rules);
          limits.guidance.push(...effect.guidance);
        } else {
          if (head.active) limits.retired.push(head.active);
          after.active = null;
        }
        db.put('limits', limits);
        if (!db.get('hold-load')) observeLoad(after.active);
        db.put('head', after);
        const receipt = { id: approval.id, target: current.target, scope: current.scope, effect, after };
        db.put('receipt:' + approval.id, receipt);
        return receipt;
      });
      if (db.get('lose-response')) throw new Error('lost response after commit');
      return receipt;
    },
  };

  async function stage(reference, rules) {
    const composition = { ...environment, rules, guidance: [guidance] };
    const current = { revision: 'review-base', composition: { ...environment, rules: [], guidance: [] } };
    const review = { ...db.get('policy'), evaluator: 'integration-review', samples: 'integration-ordinary' };
    const binding = { collaborationV: 1, policy: review, proposal: 'proposal:' + reference, base: current.revision,
      baseline: api.conventionCombination(current.composition), candidate: api.conventionCombination(composition) };
    const evaluation = await api.evaluateConventionTrial(
      independent('review', () => frozen(review, [sample('ordinary', 'local', environment.processing)])),
      { id: api.reference(binding), binding, current, candidate: composition },
    );
    assert.equal(evaluation.verdict, 'supported');
    const revision = 'formal:' + reference;
    const merge = { proposal: binding.proposal, trial: evaluation.trial, reference: 'merge:' + reference,
      revision, combination: binding.candidate };
    const formal = { revision, composition };
    db.put('qualification:' + revision, { formal, merge, binding, evaluation, policy: review });
    db.put('staged:' + reference, { reference, formal: revision, composition });
  }
  return {
    db, port, collaboration, evaluator, stage, observeLoad,
    approve(id, effect) {
      const { target, scope, authorization } = db.get('policy');
      db.put('approval:' + id, { id, target, scope, authorization, expected: db.get('head'), ...effect });
    },
    usePilotCases() {
      db.put('policy', { ...db.get('policy'), samples: 'ordinary-and-pilot-sealed' });
      db.put('cases', [sample('ordinary', 'local', environment.processing), sample('pilot', 'partner', environment.processing)]);
    },
    report: id => db.get('trial:deployment:' + id).report,
  };
}
