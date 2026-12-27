export const officeGoal = '新增一种设备领用入口，请交一份交付检查与异常恢复方案。';
export const officeQuestion = {
  id: 'delivery', question: '设备领用时怎样记录交付？如果由窗口改成自助柜，记录方式如何变化？',
  role: '交付人员', purpose: 'explain',
};
export const officePoint = { name: '设备交付', use: '设备领用', event: '发放设备', stage: '交付' };

export function officeIntent({ ways, records }, { inventory = true, window = true, stage = true } = {}) {
  const scope = '条款所列的发放方式和交付记录';
  const { name, use, event } = officePoint;
  const exit = (id, way, result) => [id, 'inventory', {
    entry: 'exit', target: '@handover', scope, event, when: `方式 = ${way}`, effect: result, basis: records,
  }];
  const rule = (id, way, result) => [id, 'rule', {
    name: '交付记录规则', target: '@handover', use: '@scenario', kind: 'observation', scope, event,
    exit: inventory ? `@${id}-exit` : records, state: 'stateless', when: `方式 = ${way}`, effect: result,
    stage: officePoint.stage, ...(stage ? { 'stage-basis': records } : {}), basis: records,
  }];
  return [
    ['handover', 'object', { name, type: 'Capability', basis: records }],
    ['scenario', 'object', { name: use, type: 'Scenario', basis: ways }],
    ['usage', 'link', { target: '@scenario', relation: 'uses', to: '@handover', basis: records }],
    ['record', 'claim', { target: '@handover', kind: 'observation', scope, text: '自助柜记录交付。', basis: records }],
    ...(inventory ? [
      ['issue', 'inventory', { entry: 'action', target: '@handover', scope, event, axis: '方式 = 窗口, 自助柜', basis: ways }],
      ['no-state', 'inventory', { entry: 'state', target: '@handover', scope, state: 'stateless',
        reason: '交付记录方式随发放方式区分', basis: records }],
      exit('counter-exit', '窗口', '纸质签收适用范围 = 仅窗口'),
      exit('cabinet-exit', '自助柜', '交付记录 = 电子'),
    ] : []),
    rule('cabinet', '自助柜', '交付记录 = 电子'),
    ...(window ? [rule('counter', '窗口', '纸质签收适用范围 = 仅窗口')] : []),
  ];
}
