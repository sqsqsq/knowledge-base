import assert from 'node:assert/strict';
import { author } from './workspace.mjs';

const event = '闭馆发放';
const stage = '发放前';
const capability = '闭馆设备发放';
const scenario = '闭馆领用';
const timeScope = '2026-11-01 至 2027-02-01 前的闭馆发放';
const unknownTopics = [
  { id: 'delegation', name: '代领手续', anchor: '代领' },
  { id: 'cancellation', name: '撤销手续', anchor: '撤销' },
];
const cases = [
  { id: 'both', inputs: { 签准: '当日签准', 值守: '值守在场' }, effect: '可发放', phrase: '当日签准且值守在场' },
  { id: 'only-signed', inputs: { 签准: '当日签准', 值守: '值守缺席' }, effect: '待核对', phrase: '当日签准但值守缺席' },
  { id: 'only-staffed', inputs: { 签准: '未签准', 值守: '值守在场' }, effect: '待核对', phrase: '未签准但值守在场' },
  { id: 'neither', inputs: { 签准: '未签准', 值守: '值守缺席' }, effect: '待核对', phrase: '未签准且值守缺席' },
];

export function exerciseAppointment(sandbox) {
  const { run } = sandbox;
  const start = run(['build', '--source', 'office', '--goal-file', '-'], '说明闭馆预约后何时可实际发放。');
  const { task } = start;
  const item = start.items.find(row => row.investigation?.path === 'reservation.md')?.item ?? start.next?.item;
  assert.ok(task && item, JSON.stringify(start));
  const read = lines => run(['read', task, '--item', item, '--source', 'office', '--path', 'reservation.md', '--lines', lines]);
  const policy = read('1-7');
  assert.match(policy.content, /须同时核对当日值班主管签准和设备值守人员在场/);
  const effective = policy.content.split(/\r?\n/).find(line => line.includes('自 2026-11-01 起执行'));
  assert.match(effective, /至 2027-02-01 起失效/);
  const unresolved = read('7-7');
  const limit = '代领和撤销另行处理，本决定未规定代领与撤销手续。';
  assert.ok(unresolved.evidence && unresolved.content.includes(limit), JSON.stringify(unresolved));
  const table = read('9-17');
  assert.ok(table.evidence);
  const intent = (id, op, fields) => [id, op, { item, scope: timeScope, ...fields }];
  const target = '@issue';
  const inv = (id, fields) => intent(id, 'inventory', { target, ...fields });
  const intents = [
    intent('issue', 'object', { name: capability, type: 'Capability', anchor: '闭馆发放记录摘要', basis: table.evidence }),
    intent('closed-use', 'object', { name: scenario, type: 'Scenario', anchor: '闭馆期间的设备领用', basis: policy.evidence }),
    intent('usage', 'link', { target: '@closed-use', to: target, relation: 'uses', basis: policy.evidence }),
    intent('effective-window', 'claim', { target: '@closed-use', kind: 'observation', text: effective, basis: policy.evidence }),
    inv('action', { entry: 'action', event, axis: ['签准 = 当日签准, 未签准', '值守 = 值守在场, 值守缺席'], basis: table.evidence }),
    inv('no-state', { entry: 'state', state: 'stateless', reason: '同一时段的发放只核当日签准及值守两项', basis: policy.evidence }),
  ];
  for (const [index, { id, inputs, effect, phrase }] of cases.entries()) {
    const line = 11 + 2 * index;
    const witness = read(`${line}-${line}`);
    assert.ok(witness.content.includes(phrase), JSON.stringify(witness));
    const when = Object.entries(inputs).map(([name, value]) => `${name} = ${value}`);
    const effectField = `发放处理 = ${effect}`;
    intents.push(inv(`${id}-exit`, { entry: 'exit', event, when, effect: effectField, basis: witness.evidence }),
      intent(id, 'rule', { name: event, target, use: '@closed-use', event, kind: 'observation', exit: `@${id}-exit`,
        state: 'stateless', stage, 'stage-basis': witness.evidence, when, effect: effectField, basis: [witness.evidence, policy.evidence] }));
  }
  for (const { id, name, anchor } of unknownTopics) {
    intents.push(intent(id, 'object', { name, type: 'Scenario', anchor, basis: unresolved.evidence }),
      intent(`${id}-limit`, 'claim', { target: `@${id}`, kind: 'observation', text: limit, basis: unresolved.evidence }));
  }
  intents.push(['unresolved-handling', 'note', { item, text: limit, basis: unresolved.evidence }]);
  const { form, write, trial } = author(run, task);
  const saved = write(form('closed-period', intents));
  for (const [id] of intents) assert.equal(saved.items?.find(row => row.id === id)?.status, 'saved', JSON.stringify(saved.items));
  const answer = trial({ op: 'ask', requestId: 'closed-period-questions', questions: [
    ...cases.map(({ id, inputs }) => ({ id, inputs, question: '闭馆领用在发放前怎样处理？已经有预约。' })),
    ...unknownTopics.map(({ id, name }) => ({ id, inputs: cases[0].inputs, question: name })),
  ].map(question => ({ ...question, role: '交付人员', purpose: 'explain' })) });
  for (const { id, effect } of cases) {
    const result = answer.results?.find(row => row.questionId === id);
    const evaluated = result?.findings?.flatMap(row => row.judgment?.findings ?? []).filter(row => row.rule.event === event);
    const hits = evaluated?.filter(row => row.state === 'hit');
    assert.equal(hits?.length, 1, JSON.stringify(result));
    assert.equal(hits[0].slots.发放处理, effect, JSON.stringify(hits));
    assert.equal(hits[0].rule.scope, timeScope);
    assert.equal(evaluated.filter(row => row.state === 'excluded').length, 3, JSON.stringify(evaluated));
  }
  const recordedWindow = answer.results[0].materials.find(row => row.record?.name === scenario)?.record;
  assert.ok(recordedWindow?.claims.some(row => row.text === effective && row.evidence.length));
  const unresolvedResults = unknownTopics.map(({ id, name }) => {
    const result = answer.results.find(row => row.questionId === id);
    assert.equal(result?.status, 'partial', JSON.stringify({ id, status: result?.status, gaps: result?.gaps }));
    assert.match(result.gaps.join('\n'), /未决/);
    const record = result.materials.find(row => row.record?.name === name)?.record;
    assert.ok(record?.claims.some(row => row.kind === 'observation' && row.text === limit && row.evidence.length), JSON.stringify(result.materials));
    const verdicts = result.findings.flatMap(row => row.judgment?.findings ?? []);
    assert.ok(verdicts.every(row => row.state !== 'hit'), JSON.stringify(verdicts));
    assert.ok(result.findings.every(row => row.rule?.effect === undefined), JSON.stringify(result.findings));
    return { id, status: result.status, sourceLimit: limit };
  });
  return { revision: answer.revision, cases: cases.map(({ id, effect }) => [id, effect]),
    period: { scope: timeScope, recorded: effective }, unresolved: unresolvedResults };
}
