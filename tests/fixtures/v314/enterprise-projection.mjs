const k1 = '1'.repeat(40);
const k2 = '2'.repeat(64);

export const ids = Object.freeze({
  scope: 'cap.inspection', gap: 'cap.retest', walkup: 'use.walkup', evening: 'use.evening',
  rule: 'rule.clearance/first', fallback: 'rule.clearance/fallback', proof: 'proof.register',
  field: 'equipment.locker/fields/ticket', fieldPage: 'equipment.locker', idle: 'object.cabinet-spare',
  description: 'note.log/label', blank: 'rule.unbound/missing',
});

export function enterpriseProjectionFixture(projectAudience) {
  const { scope, gap, walkup, evening, rule, fallback, proof, fieldPage } = ids;
  const basis = [proof];
  const use = (id, text) => ({ id, rel: 'uses', to: scope, text, kind: 'implementation', evidence: basis });
  const first = use('primary', 'Looking up the inspection certificate');
  const parallel = use('manual-check', 'Comparing the paper entry to the certificate');
  const point = { controls: scope, event: 'release', stage: 'inspection' };
  const wrap = (record, revision = k1) => ({
    record: { evidence: [], ...record }, origin: { namespace: 'equipment', revision, path: 'kb/' + record.id + '.md', blob: revision },
    content: record.name, body: record.name, visible: true,
  });
  const room = (links, revision) => wrap({ id: evening, type: 'Scenario', name: 'Evening locker handover', links }, revision);
  const claim = (id, returns) => ({
    id, rev: 3, text: 'During inspection return ' + returns, scope: 'equipment', kind: 'implementation',
    depends_on: ['equipment.locker.Ticket'], when: { always: true }, effect: { returns }, evidence: basis,
  });
  const base = [
    wrap({ id: scope, type: 'Capability', name: 'Inspection certificate', aliases: ['certificate registry'] }),
    wrap({ id: gap, type: 'Capability', name: 'Retest queue' }),
    wrap({ id: ids.idle, type: 'Object', name: 'Spare cabinet' }),
    wrap({ id: fieldPage, type: 'Object', name: 'Equipment locker',
      fields: [{ id: 'ticket', value: 17, name: 'Ticket', kind: 'observation', evidence: basis }] }),
    wrap({ id: proof, type: 'Evidence', name: 'Locker inspection register', location: 'Entry 17', version: 'edition 1' }),
    wrap({ id: walkup, type: 'Scenario', name: 'Walkup counter', links: [use('attendant', 'Attendant checks certificate')] }),
    wrap({ id: 'rule.clearance', type: 'BusinessRule', name: 'Clearance', ...point, applies_to: [evening],
      claims: [claim('first', 'hold'), claim('fallback', 'escalate')] }, k2),
    wrap({ id: 'decision.override', type: 'Decision', name: 'Locker supervisor decision', status: 'approved',
      authority: 'Locker supervisor', scope: 'equipment', evidence: basis, from: '2026-01-01',
      over: rule + '@3', under: fallback + '@3', when: { always: true }, slots: ['returns'] }),
  ];
  const gapEvent = { root: gap, owner: gap, direction: 'in', relation: 'uses' };
  const view = snapshot => ({ target: 'synthetic-inspections', audience: 'operators', snapshot, namespace: 'equipment',
    lineage: 'equipment-release', semanticVersion: 'kb.reading/1', knownAt: '2026-11-03T00:00:00Z', policy: 'operator-1', restricted: false });
  const m1 = projectAudience(view('M1'), [...base, room([first, parallel], k1)], [gapEvent]);
  const m2 = projectAudience(view('M2'), [...base, room([first], k2)], [gapEvent]);
  const noUse = projectAudience(view('NEG-no-use'), [...base, room([], k2)], [gapEvent]);

  const explanation = wrap({ id: 'note.log', type: 'Observation', name: 'Register labels',
    claims: [{ id: 'label', text: 'The register puts the ticket first', kind: 'observation', evidence: basis }] });
  const unbound = wrap({ id: 'rule.unbound', type: 'BusinessRule', name: 'Unresolved clearance',
    event: point.event, stage: point.stage, claims: [{ id: 'missing', text: 'Verify the applicable instrument',
      kind: 'requirement', evidence: basis }] });
  const controls = projectAudience(view('controls'), [...base, room([first], k2), explanation, unbound], [gapEvent]);
  const annex = 'proof.annex';
  const ruleReadback = (snapshot, revision, evidence) => {
    const members = base.filter(row => row.record.id !== 'rule.clearance');
    if (evidence.includes(annex)) members.push(wrap({ id: annex, type: 'Evidence', name: 'Inspection annex' }, revision));
    members.push(wrap({
      id: 'rule.clearance', type: 'BusinessRule', name: 'Clearance conditions', ...point,
      modality: 'may', time_basis: 'handover', zone: 'UTC', within: { use: scope, position: 'locker' },
      claims: [
        { ...claim('first', 'hold'), evidence, modality: 'must', time_basis: 'inspection-clock', zone: 'Asia/Shanghai',
          when: { all: [{ use: scope, risk: 'high' }, { not: { any: [{ use: [scope, evening] }, { manual: true }] } }] },
          within: { use: scope, disposition: 'held' } },
        claim('fallback', 'escalate'),
      ],
    }, k2));
    return projectAudience(view(snapshot), [...members, room([first], k2)]);
  };
  const unorderedProofs = ruleReadback('unordered-proofs', k1, [proof, annex, proof]);
  const mixedProofs = ruleReadback('mixed-proofs', k2, [annex, proof]);
  const conditions = ruleReadback('conditions', k1, basis);
  return { m1, m2, noUse, controls, unorderedProofs, mixedProofs, conditions, point, k1, k2 };
}
