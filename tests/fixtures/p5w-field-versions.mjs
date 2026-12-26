export const policyP1 = [
  'def decide(mode):',
  '    if mode == "reuse":',
  '        return "R"',
  '    return "N"',
  '',
].join('\n');

export const policyP2 = [
  'def decide(mode):',
  '    if mode == "priority":',
  '        return "H"',
  '    if mode == "reuse":',
  '        return "R"',
  '    return "N"',
  '',
].join('\n');

export const gateG1 = [
  'export function screen(code, timedOut) {',
  '  if (timedOut === true) return false;',
  '  return code === "R";',
  '}',
  '',
].join('\n');

export const gateG2 = [
  'export function screen(code, timedOut) {',
  '  if (timedOut === true) return false;',
  '  if (code === "H") return "REVIEW";',
  '  return code === "R";',
  '}',
  '',
].join('\n');

export const receiver = [
  'export function classify(flag) {',
  '  if (flag === true) return "REUSABLE";',
  '  if (flag === false) return "NEW";',
  '  return "UNHANDLED";',
  '}',
  '',
].join('\n');

export const fieldRoute = {
  id: '受管的策略到本地处置比对',
  steps: [
    { source: '策略', path: 'policy.py', entry: 'decide', vary: { mode: ['reuse', 'priority', 'standard'] } },
    { source: '网关', path: 'gate.mjs', entry: 'screen', receive: 'code',
      vary: { timedOut: [false, true] }, absentWhen: { timedOut: true }, forward: [false, true] },
    { source: '接收', path: 'consumer.mjs', entry: 'classify', receive: 'flag' },
  ],
};
