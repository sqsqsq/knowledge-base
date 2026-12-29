export const graphIDs = {
  cap: 'object.inspection', locker: 'object.locker', field: 'object.locker/fields/key', gap: 'object.other',
  walkup: 'use.walkup', evening: 'use.evening', rule: 'rule.release/check', alternate: 'rule.release/alternate',
  proof: 'proof.register', prefix: 'object.inspection-child', wildcard: 'rule.period/check',
};
export const graphRevisions = { first: '1'.repeat(40), second: '2'.repeat(64) };
export const graphPoint = { controls: graphIDs.cap, event: 'release', stage: 'inspection' };
export const graphView = (snapshot, target = 'graph-trial') => ({
  target, audience: 'operators', snapshot, namespace: 'locker', lineage: 'locker-trial',
  semanticVersion: 'kb.reading/1', knownAt: '2026-11-03T00:00:00Z', policy: 'staff-policy', restricted: false,
});
export const graphMember = (record, revision = graphRevisions.first) => ({
  record: { evidence: [], ...record }, origin: { namespace: 'locker', revision, path: record.id + '.md', blob: revision },
  content: record.name, body: record.name, visible: true,
});

export function graphFixture(projectAudience) {
  const { cap, locker, field, gap, walkup, evening, rule, alternate, proof, prefix } = graphIDs;
  const proofRefs = [proof];
  const use = (id, to) => ({ id, rel: 'uses', to, text: 'Authorized use', kind: 'implementation', evidence: proofRefs });
  const claim = id => ({ id, rev: 1, text: 'Keep the receipt', kind: 'implementation',
    scope: 'locker', evidence: proofRefs, depends_on: [field], effect: { returns: 'pending' } });
  const common = [
    graphMember({ id: cap, type: 'Capability', name: 'Inspection certificate', aliases: ['licence registry'] }),
    graphMember({ id: prefix, type: 'Capability', name: 'Secondary inspection' }),
    graphMember({ id: gap, type: 'Capability', name: 'Outside inspection' }),
    graphMember({ id: locker, type: 'Object', name: 'Spare locker',
      fields: [{ id: 'key', name: 'Locker number', value: 7, kind: 'observation', evidence: proofRefs }] }),
    graphMember({ id: proof, type: 'Evidence', name: 'Test register', location: 'entry 3', version: '1' }),
    graphMember({ id: walkup, type: 'Scenario', name: 'Walkup counter', links: [use('check', cap), use('prefix', prefix)] }),
    graphMember({ id: 'rule.release', type: 'BusinessRule', name: 'Release decision', ...graphPoint,
      claims: [claim('check'), claim('alternate')] }, graphRevisions.second),
    graphMember({ id: 'rule.period', type: 'BusinessRule', name: 'General inspections', controls: cap,
      claims: [claim('check')] }),
    graphMember({ id: 'decision.priority', type: 'Decision', name: 'Supervision', status: 'approved', authority: 'Manager',
      scope: 'locker', evidence: proofRefs, from: '2026-01-01', over: rule + '@1', under: alternate + '@1',
      when: { always: true }, slots: ['returns'] }),
  ];
  const room = (links, revision) => graphMember({ id: evening, type: 'Scenario', name: 'Evening counter', links }, revision);
  const main = use('check', cap);
  const extra = use('comparison', cap);
  const gapEvent = { root: gap, owner: gap, direction: 'in', relation: 'uses' };
  const m1 = projectAudience(graphView('M1'), [...common, room([main, extra])], [gapEvent]);
  const m2 = projectAudience(graphView('M2'), [...common, room([main], graphRevisions.second)], [gapEvent]);
  const negative = projectAudience(graphView('NEG-no-use'), [...common, room([], graphRevisions.second)], [gapEvent]);
  return { m1, m2, negative };
}
