export const at = '2026-02-15';
export const ref = 'refs/heads/main';
export const target = '领用知识';
export const windowId = 'scenario.window';
export const kioskId = 'scenario.kiosk';
export const capability = 'capability.issue';
export const application = 'object.application';
export const scope = '东部设备领用';
export const values = { region: '东部', channel: '柜台', use: windowId, event: '提交领用', state: '待领取' };
export const outsidePriority = '预约窗口';
export const wait = '等待复核';
export const handoff = '直接交付';
export const qualification = '核对领用资格';
export const shared = '每种领用方式均先核对领用资格。';
export const credential = '窗口办理时核验证件。';
export const scan = '柜机办理时扫描取件码。';
export const credentialResult = '窗口提交待领取的申请后，返回证件核验指引。';
export const scanResult = '柜机提交待领取的申请后，返回取件码扫描指引。';

const identity = key => ({ namespace: 'equipment-issue', key, period: '2026' });
const definitions = [
  [application, 'BusinessObject', '领取申请'],
  [capability, 'Capability', '设备领用'],
  [windowId, 'Scenario', '窗口领用'],
  [kioskId, 'Scenario', '柜机领用'],
];

export function subjects(evidence) {
  return definitions.map(([id, type, name]) => ({
    id, type, name, identity: identity(id), evidence: [evidence],
    ...(id === windowId ? { aliases: ['柜台领用'] } : {}),
    ...([windowId, kioskId].includes(id) ? {
      links: [{ id: 'use-issue', rel: 'uses', to: capability, kind: 'observation', scope, evidence: [evidence] }],
    } : {}),
  }));
}

export const definitionText = '东部设备领用可经窗口或柜机办理。窗口也称柜台，含现场柜台和预约窗口两种渠道。两种用途使用同一领取申请。';
const waitText = '东部提交待领取的申请后，须等待复核。';
const handoffText = '东部提交待领取的申请后，须直接交付。';
const priorityText = '东部柜台两条处置规定同时命中时，直接交付优先于等待复核。';
const approvalWindow = { scope, from: '2026-01-01', until: '2026-04-01' };
const evidence = (id, name, location) => ({ id, name, type: 'Evidence', source: 'test-register',
  version: '2026-Q1', location, evidence: [] });
const decision = (id, name, proof) => ({ id, name, type: 'Decision', status: 'approved', authority: '测试登记责任方',
  ...approvalWindow, evidence: [proof] });

export function e1(variant) {
  const rule = (id, name, text, effect, proof, authority, use, controls = application) => ({
    id, name, type: 'BusinessRule', evidence: [proof], controls, applies_to: use,
    approval: { authority, ...approvalWindow },
    claims: [{ id: 'submit', label: name, text, kind: 'requirement', scope, event: values.event,
      state: [values.state], when: { region: values.region },
      effect, evidence: [proof] }],
  });
  const waitUse = variant === '分渠道' ? kioskId : windowId;
  const rows = [
    ...subjects('evidence.definition'),
    evidence('evidence.definition', '领用登记', '入口登记第 1 条'),
    evidence('evidence.wait', '等待规定原文', '获准制度第 1 条'),
    evidence('evidence.qualification', '共同资格原文', '获准制度第 3 条'),
    decision('decision.wait', '等待规定获准记录', 'evidence.wait'),
    decision('decision.qualification', '共同资格获准记录', 'evidence.qualification'),
    rule('rule.wait', '等待规定', waitText, wait, 'evidence.wait', 'decision.wait', waitUse),
    rule('rule.qualification', '共同资格规定', shared, qualification, 'evidence.qualification',
      'decision.qualification', [windowId, kioskId], capability),
  ];
  if (variant !== '只留等待') rows.push(
    evidence('evidence.handoff', '交付规定原文', '获准制度第 2 条'),
    decision('decision.handoff', '交付规定获准记录', 'evidence.handoff'),
    rule('rule.handoff', '交付规定', handoffText, handoff,
      'evidence.handoff', 'decision.handoff', windowId),
  );
  const priority = ['交付优先', '优先依据未取得'].includes(variant);
  if (priority) rows.push(
    { ...decision('decision.priority', '交付优先登记', 'evidence.priority'),
      over: 'rule.handoff/submit', under: 'rule.wait/submit', when: { region: values.region, channel: values.channel } },
  );
  if (variant === '交付优先') rows.push(evidence('evidence.priority', '优先决定原文', '优先登记第 1 条'));
  const documents = [
    ['入口.md', definitionText], ['资格.md', shared],
    ['等待.md', waitText],
    ...(variant === '只留等待' ? [] : [['交付.md', handoffText]]),
    ...(variant === '交付优先' ? [['优先.md', priorityText]] : []),
  ];
  return { rows, documents };
}

export const e2Documents = [
  { id: 'window', text: credential, applies: windowId, event: '核证' },
  { id: 'kiosk', text: scan, applies: kioskId, event: '扫码' },
  { id: 'shared', text: shared, applies: [windowId, kioskId], event: '资格核对' },
];

export function e2Candidate(document, exit, { renamed, sameAction }) {
  return {
    form: 'rule', subject: document.id === 'shared' ? '资格核对' :
      renamed && document.id === 'window' ? '柜台证件检查' : '入口核对',
    kind: 'observation', scope, text: document.text, evidence: exit.evidence,
    detail: { controls: document.id === 'shared' ? capability : application, applies_to: document.applies,
      ...(!sameAction || document.id === 'shared' ? { stateless: '逐次核对' } : {}),
      branches: [{ id: document.id, exit: exit.id, when: { region: values.region },
        event: sameAction && document.id !== 'shared' ? values.event : document.event,
        ...(sameAction && document.id !== 'shared' ? { state: [values.state] } : {}),
        effect: { state: 'unchanged', returns: exit.returns, sends: [] }, evidence: exit.evidence }] },
  };
}
