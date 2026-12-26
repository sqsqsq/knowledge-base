// Independently supplied source records for the twelve cross-domain probes.
const operation = { actor: '客服', action: '转发', item: '内部复盘', purpose: '客户答复', audience: '公众' };
const at = '2026-04-20';
export const probes = [
  ['退货改为顾客自行寄回。', 'CQ-D2', { values: { way: '寄回' } }, [
    { id: 'eligibility', when: {}, effect: '核实资格' },
    { id: 'code', when: { way: '上门' }, effect: '核实取件码' },
    { id: 'freight', when: { payer: '客户' }, effect: '承担费用' },
  ], 'conditions_missing'],
  ['仓库加一道扫码放行。', 'CQ-A1', {}, [
    { space: '批次', key: '放行' }, { space: '门岗', key: '放行' },
  ], 'cross_source_unmapped'],
  ['出差制度更新了，旧申请按哪版报？', 'CQ-E2', { at }, [
    { id: 'old', recorded: '2025-01-01', kind: 'approved', from: '2025-01-01', until: '2026-05-01' },
    { id: 'next', recorded: '2026-04-10', kind: 'approved', from: '2026-05-01' },
  ], 'effective'],
  ['能删掉导出接口 v2 的 region 字段吗？', 'CQ-F3', { changed: ['v2.region'] }, [
    { input: 'v2.region', dependent: '库存日报' }, { input: '库存日报', dependent: '日报测试' },
    { input: 'v1.region', dependent: '报表存档' },
  ], 'recheck'],
  ['新增手工绑卡，本期不做扫描。', 'CQ-D1', { start: '建立绑定' }, [
    { from: '保存', rel: 'uses', to: '建立绑定' }, { from: '开通', rel: 'uses', to: '建立绑定' },
    { from: '核对授权', rel: 'constrains', to: '开通' },
  ], 'witnessed_paths'],
  ['各事业部都做了预约，能合成一个公共服务吗？', 'CQ-I1', { start: '受理' }, [
    { from: '受理', rel: 'handsTo', to: '排期' }, { from: '排期', rel: 'handsTo', to: '专属资源' },
  ], 'witnessed_paths'],
  ['下月起停掉纸质申请，会发生什么？', 'CQ-J1', { factor: 'channel' }, [
    { id: 'new', before: { channel: '纸质' }, after: { channel: '线上' }, resultBefore: '窗口', resultAfter: '网站' },
    { id: 'old', before: { channel: '纸质' }, after: { channel: '线上' }, resultBefore: '补件', resultAfter: '补件' },
  ], 'contrast_observed'],
  ['上次配送延迟，扩容就好了，这次也扩容吗？', 'T7', { citations: ['one', 'two'] }, [
    { id: 'one', parents: ['dispatch'] }, { id: 'two', parents: ['dispatch'] },
    { id: 'dispatch', parents: [], event: '延迟记录一' },
  ], 'one_origin'],
  ['最近总有人反映知识库答不出维修问题，帮我找遗漏。', 'CQ-L1', {}, [
    { item: '返修', kind: 'expect', inventory: '工单' }, { item: '首次维修', kind: 'expect', inventory: '工单' },
    { item: '首次维修', kind: 'found' },
  ], 'coverage_gap'],
  ['两地报表里的按时交付率为什么相差这么大？', 'CQ-M1', {}, [
    { id: 'a', numerator: '按时', denominator: '订单', grain: '单', unit: '单', window: '月', zone: 'UTC', exclusions: '退货' },
    { id: 'b', numerator: '按时', denominator: '包裹', grain: '件', unit: '件', window: '月', zone: 'UTC', exclusions: '无' },
  ], 'dimensions_differ'],
  ['新同事要向客户解释延期，能直接转发内部复盘吗？', 'T9', { ...operation, at }, [
    { ...operation, kind: 'deny', id: 'internal', from: '2026-01-01' },
  ], 'restricted'],
  ['操作手册纠正了，旧工单里的建议还可以用吗？', 'CQ-P1', { at }, [
    { clause: '新设备', sequence: 1, version: 'v1', action: 'base', value: '原流程' },
    { clause: '新设备', sequence: 2, version: 'v2', action: 'replace', replaces: 'v1', value: '新流程' },
    { clause: '旧设备', sequence: 1, version: 'v1', action: 'base', value: '原流程' },
  ], 'rebuilt'],
];

export const additional = [
  ['记录状态与实际结果怎样变化？', 'CQ-C1', {}, [
    { side: 'before', id: '登记', value: '等待' }, { side: 'after', id: '登记', value: '完成' },
  ], 'changed'],
  ['验收目标落到哪个实现？', 'CQ-G1', { start: '交付' }, [
    { from: '签收组件', rel: 'implements', to: '交付' },
  ], 'witnessed_paths'],
  ['变动接口还有哪些使用者？', 'CQ-H1', { start: '事件' }, [
    { from: '调度', rel: 'uses', to: '事件' }, { from: '派发', rel: 'uses', to: '调度' },
  ], 'witnessed_paths'],
  ['这个延迟能用故障假设解释吗？', 'CQ-K1', { values: { failed: '否' } }, [
    { id: 'server', when: { failed: '是' }, effect: '服务中断' },
    { id: 'route', when: { address: '错误' }, effect: '地址错误' },
  ], 'conditions_missing'],
  ['内部指引已经纳入本地流程吗？', 'CQ-N1', { subject: '指引', version: '2', unit: '区域', at }, [
    { id: 'decision', subject: '指引', version: '2', unit: '区域', kind: 'adopt', from: '2026-01-01' },
  ], 'adoption_recorded'],
  ['故障恢复检查还少哪些步骤？', 'CQ-O1', {}, [
    { kind: 'expect', item: '复查', inventory: '指引' }, { kind: 'found', item: '复查' },
  ], 'listed_scope_covered'],
];
