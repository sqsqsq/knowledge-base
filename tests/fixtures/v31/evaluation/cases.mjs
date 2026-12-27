// Handwritten from the ordered registrations, branch bodies and selected settings.
// The replay driver consumes these inputs and never supplies expected values.
const local = {
  key: ['pay', 'enroll'], result: 'PENDING', cases: { c1: 'PENDING' },
  outbox: [{ type: 'grant.requested.v1', linkId: 'b1', caseId: 'c1' }], forwarded: [],
};

export const enrollment = [
  { id: 'F1 gray', version: 'f1', setting: 'standard', channel: 'gray', expected: local },
  { id: 'F1 ordinary', version: 'f1', setting: 'standard', channel: 'ordinary', expected: local },
  { id: 'F2 ordinary, gray switch on', version: 'f2', setting: 'partner', channel: 'ordinary', expected: local },
  { id: 'F2 gray explicitly off', version: 'f2', setting: 'standard', channel: 'gray', expected: local },
  {
    id: 'F2 gray on', version: 'f2', setting: 'partner', channel: 'gray',
    expected: {
      key: ['partner', 'enroll'], result: 'PENDING', cases: {}, outbox: [],
      forwarded: [{ linkId: 'b1', caseId: 'c1' }],
    },
  },
  {
    id: 'binding inactive', version: 'f2', setting: 'partner', channel: 'ordinary', inactive: true,
    expected: { key: ['pay', 'enroll'], result: 'BINDING_REQUIRED', cases: {}, outbox: [], forwarded: [] },
  },
  {
    id: 'binding reusable', version: 'f2', setting: 'partner', channel: 'ordinary', reusable: true,
    expected: { key: ['pay', 'enroll'], result: 'OPEN', cases: { c1: 'OPEN' }, outbox: [], forwarded: [] },
  },
];

export const misplacedKeys = [
  { key: ['cards', 'enroll'], result: 'UNMATCHED' },
  { key: ['pay', 'bind'], result: 'UNMATCHED' },
  { key: ['grant.decided.v1'], result: 'UNMATCHED' },
];

export const receipt = {
  operations: ['PENDING', 'PENDING', 'HANDLED', 'IGNORED', 'HANDLED'],
  cases: { c1: 'REJECTED', c2: 'OPEN' },
  beforeReplies: { c1: 'PENDING', c2: 'PENDING' },
  outbox: [
    { type: 'grant.requested.v1', linkId: 'b1', caseId: 'c1' },
    { type: 'grant.requested.v1', linkId: 'b1', caseId: 'c2' },
  ],
};

const authorizationAction = {
  version: 'F1', channel: 'gray', binding: 'ACTIVE', policy: 'NEW',
  result: 'PENDING', caseWrite: 'PENDING', localRequest: 'grant.requested.v1',
};

export const authorizationTrace = Object.fromEntries([
  ['candidate', 'source'], ['K', 'formal-ref'], ['loaded-M', 'loaded-members'],
  ['read', 'audience-read'], ['final-input', 'observed-input'], ['draft', 'artifact'], ['received', 'artifact'],
].map(([stage, evidence]) => [stage, { state: 'confirmed', facts: authorizationAction, evidence }]));

export const bindingAcceptance = {
  goal: '新增一种绑卡方式',
  names: { bind: '绑卡', save: '仅保存绑定', open: '随后开通' },
  scope: '合成绑卡', date: '2026-12-05',
  point: { stage: '校验绑定', zone: 'Asia/Shanghai', time_basis: '业务日' },
  when: { grayPartner: 'off', channel: 'gray', binding: 'ACTIVE', policy: 'NEW' },
  priorStates: ['NONE', 'OPEN', 'PENDING', 'REJECTED'],
  effect: { returns: 'PENDING', state: 'PENDING', sends: ['grant.requested.v1'] },
  approvalWindow: { from: '2026-11-01', until: '2027-01-01' },
};
