import { application, scope, windowId, values } from './architecture-baseline.mjs';

export const conditions = {
  region: values.region, channel: ['APP', 'MINI'], risk: ['NORMAL', 'HIGH'], policy_result: ['REUSABLE', 'OTHER'],
  state: 'NONE', binding: 'ACTIVE', use: windowId,
};
export const resultAt = {
  open: { state: { set: 'OPEN' }, returns: 'OPEN', request: false },
  defer: { state: { set: 'PENDING' }, returns: 'PENDING', request: true },
};
const valid = { from: '2026-01-01', until: 'open' };
const requirement = 'rule.issue';
const approve = (id, name, authorizes, evidence, extra = {}) => ({
  id, name, type: 'Decision', status: 'approved', scope, authority: '独立合成批准方',
  from: valid.from, evidence: [evidence], authorizes, ...extra,
});

export function structuredRules({ returnOnly = false, withPriority = true, cutoff, observed = false, wrongRevision = false } = {}) {
  const signals = [
    ['reuse', '正常复用直接交付', { policy_result: 'REUSABLE' }, resultAt.open],
    ['wait', '其他策略等待', { policy_result: 'OTHER' }, resultAt.defer],
    ['high', '高风险时交人工复核', { all: [{ risk: 'HIGH' }, { policy_result: 'REUSABLE' }] }, resultAt.defer],
  ];
  const claims = signals.map(([id, text, when, effect]) => ({
    id, label: id, rev: 1, valid: cutoff ? { ...valid, until: cutoff } : valid,
    text, when, effect, evidence: ['evidence.requirement'],
    approval: { scope, authority: 'decision.requirement', from: valid.from },
  }));
  const page = {
    id: requirement, type: 'BusinessRule', format: 'kb.record/2', name: '领用处理分支',
    kind: 'requirement', modality: 'must', controls: application, applies_to: windowId,
    scope, event: values.event, stage: 'local_completion', time_basis: 'submitted_at', zone: 'Asia/Shanghai',
    within: conditions, evidence: ['evidence.requirement'], claims,
    precedence: withPriority ? [{
      id: 'elevate', rev: 1, over: 'high@1', under: ['reuse@1'], when: 'intersection',
      slots: Object.keys(resultAt.defer), evidence: ['evidence.priority'], authority: 'decision.priority',
    }] : undefined,
  };
  const proof = (id, name) => ({ id, name, type: 'Evidence', evidence: [], location: name + '第 1 条', version: '领用台账-1' });
  return [
    proof('evidence.requirement', '结果条款原文'),
    proof('evidence.priority', '复核优先决定'),
    approve('decision.requirement', '规则结果批准', claims.map(clause => requirement + '/' + clause.id + (wrongRevision ? '@2' : '@1')),
      'evidence.requirement', returnOnly ? { slots: ['returns'] } : {}),
    ...(withPriority ? [approve('decision.priority', '高风险覆盖批准', [requirement + '/elevate@1'], 'evidence.priority')] : []),
    page,
    ...(observed ? [{
      ...page, id: 'rule.actual', kind: 'implementation', name: '单次实现观察',
      precedence: undefined, evidence: ['evidence.actual'], claims: [{
        ...claims[2], id: 'high', text: '实现实际直接交付', effect: resultAt.open, evidence: ['evidence.actual'], approval: undefined,
      }],
    }, proof('evidence.actual', '实现回读原文')] : []),
  ];
}

export function resultStatement(rule, slots, purpose = 'requirement') {
  const { event, state, when, premises, stateless, within, stage, time_basis, zone, applies_to, modality } = rule;
  return {
    where: '办理设计/处理分支', ref: rule.ref, disposition: 'use', reason: '按有效条款逐项核实',
    condition: { event, state, when, premises, stateless, within, stage, time_basis, zone, use: applies_to, modality },
    purpose, results: slots.map(slot => ({ slot, value: rule.effect[slot], basis: [rule.ref] })),
  };
}
