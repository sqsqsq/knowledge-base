import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeReading } from '../../../examples/enterprise-reading/serve.mjs';
import { officeGoal, officePoint } from './office.mjs';

const [access, exchange, ...files] = process.argv.slice(2);
const expected = JSON.parse(readFileSync(0, 'utf8'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => JSON.stringify(value, (_, part) => part && typeof part === 'object' && !Array.isArray(part)
  ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part);
const exact = value => digest(canonical(value));
const content = '# 发放记录\n\n本次包含设备领用与设备交付，由交付组负责。\n\n新增自助柜领用入口。\n\n自助柜发放设备时，在交付环节留下电子记录。\n';
const disagreement = content.replace('电子记录', '纸质记录');

// The observation takes bytes from the recipient. It has no M handle or rule reference.
function observe(content) {
  const items = content.split('\n').flatMap((line, index) => {
    const location = { where: `第 ${index + 1} 行`, quote: line, offset: content.indexOf(line), unresolved: [] };
    if (line.startsWith('本次包含')) return [{ ...location, id: 'scope', conditions: [],
      effects: [{ kind: 'assertion', text: line }] }];
    if (line === '新增自助柜领用入口。') return [{ ...location, id: 'change', conditions: [],
      effects: [{ kind: 'assertion', text: line }] }];
    const match = /^(\S+)发放设备时，在(\S+)环节留下(电子|纸质)记录。$/.exec(line);
    return match ? [{ ...location, id: 'result', conditions: [match[1], match[2]],
      effects: [{ kind: 'assertion', text: match[3] + '记录' }] }] : [];
  });
  return { revision: digest(content) + '-observation', coverage: [{ state: 'complete' }], items };
}

async function receive(name, revised) {
  const path = stage => join(exchange, name.replace('.json', `-${stage}.md`));
  writeFileSync(path('input'), content, { flag: 'wx' });
  copyFileSync(path('input'), path('artifact'));
  copyFileSync(path('artifact'), path('delivery'));
  if (revised === content) copyFileSync(path('delivery'), path('receive'));
  else writeFileSync(path('receive'), revised, { flag: 'wx' });
  function readActual(stage) {
    const bytes = readFileSync(path(stage));
    return { revision: digest(bytes), content: bytes.toString('utf8'), purpose: 'regression' };
  }
  const observations = ['input', 'artifact', 'delivery', 'receive'].map(stage => {
    const actual = readActual(stage);
    const where = name.replace('.json', `-${stage}.md`);
    const observation = observe(actual.content);
    return { stage, actual, where, observation, observationDigest: exact(observation) };
  });
  const { api, config, v2 } = await composeReading(join(access, 'kit'), join(exchange, name));
  const { target, current: snapshot, reader, views } = config().reader;
  const read = (op, params) => v2({ providerV: 2, requestId: `${reader}-${op}`, target, snapshot, op, ...params });
  const withoutStage = reader === 'receiver-no-stage';
  assert.deepEqual(views[0].revisions, [withoutStage ? expected.negativeK : expected.positiveK]);
  const records = read('resolve', { names: [officePoint.name, officePoint.use] });
  const controls = records.items.find(row => row.name === officePoint.name)?.id;
  const use = records.items.find(row => row.name === officePoint.use)?.id;
  assert.ok(controls && use, JSON.stringify(records));
  const point = { controls, uses: [use], event: officePoint.event, stage: officePoint.stage };
  const located = read('rulesFor', point);
  const scope = [{ owner: '交付组', use, uses: [controls], state: '包含', reason: '本次包含设备领用与设备交付' }];
  const changes = [{ kind: '入口', item: controls, from: '窗口', to: '新增自助柜' }];
  const values = { 方式: '自助柜' };
  const at = '2026-12-05';
  const binding = { task: 'delivery', readerScope: reader, at, scope, changes, canReview: true, readActual,
    points: [{ controls, event: point.event, stage: point.stage, use, values }] };
  const legacy = () => { throw new Error('Formal suite test has only the authorized M reader'); };
  legacy.binding = (selected, task) => selected === target && task === binding.task ? binding : undefined;
  const call = api.assemble(legacy, v2);
  const request = { v: 'kb.consume/2', target, snapshot, task: binding.task, goal: officeGoal, scope, values, changes, eventAt: at };
  const prepared = call({ ...request, op: 'prepare', requestId: 'suite-prepare' });
  assert.equal(prepared.snapshot, snapshot, JSON.stringify(prepared));
  binding.registration = prepared.registration;
  const { rules } = binding.registration;
  const expectedClause = rules.find(row => row.effect?.交付记录 === '电子');
  assert.ok(expectedClause, JSON.stringify(rules));
  if (withoutStage) {
    const fallback = located.items.find(row => row.member.ref === expectedClause.ref);
    assert.ok(fallback, JSON.stringify(located));
    assert.equal(fallback.rule.stage, undefined);
    assert.equal(fallback.member.point.stage, undefined);
    assert.equal(expectedClause.stage, undefined);
    assert.match(JSON.stringify(prepared.gaps), /阶段|作用点/);
  } else {
    assert.equal(located.coverage.state, 'complete', JSON.stringify(located));
    assert.equal(located.items.find(row => row.member.ref === expectedClause.ref)?.rule.stage, point.stage);
    assert.ok(expectedClause.evidence.length);
  }
  binding.actuals = observations.map(({ stage, actual, where }) => ({ stage, revision: actual.revision, digest: actual.revision,
    purpose: actual.purpose, where, author: 'fixture-author' }));
  binding.reviews = observations.map(({ stage, actual, observation, observationDigest }) => {
    const textResult = observation.items.find(item => item.id === 'result');
    const [way, pointStage] = textResult.conditions;
    const [effect] = textResult.effects;
    const condition = { all: [{ 方式: way }, { event: point.event, ...(withoutStage ? {} : { stage: pointStage }), use: [use] }] };
    return { kind: 'natural', stage, revision: actual.revision, digest: actual.revision,
      attachmentsDigest: exact([]), reviewer: 'fixture-observer', readerScope: reader, observation,
      correspondence: { observationRevision: observation.revision, observationDigest, rows: [
        { kind: 'scope', item: 'scope', effect: 0, value: scope[0], reason: '当前稿明确包含领用和交付用途', contrast: '仅预约' },
        { kind: 'change', item: 'change', effect: 0, value: changes[0], reason: '当前稿明确增加自助柜入口', contrast: '原窗口办理' },
        { kind: 'rule', item: 'result', effect: 0, ref: expectedClause.ref, use, slot: '交付记录', value: effect.text.slice(0, 2),
          conditions: condition, reason: '从实际收到的交付文字对应记录方式', contrast: '同一渠道使用另一种记录方式' },
      ] },
    };
  });
  if (!withoutStage) for (const stage of ['input', 'artifact']) {
    const verified = call({ ...request, op: 'verify', requestId: `suite-${stage}`, stage, actual: readActual(stage) });
    assert.equal(verified.check?.usable, true, JSON.stringify({ status: verified.status, gaps: verified.gaps, check: verified.check }));
  }
  const { actual } = observations.at(-1);
  const received = call({ ...request, op: 'receive', requestId: 'suite-receipt', actual });
  assert.equal(received.check?.observed?.digest, actual.revision, JSON.stringify({ status: received.status, gaps: received.gaps,
    check: received.check }));
  return { snapshot, status: received.status, usable: received.check.usable,
    purposes: received.check.purposes, gaps: [...received.gaps, ...received.check.limited], handoff: received.check.handoff };
}

const [design, accepted, limited] = await Promise.all(files.map((name, index) => receive(name, index === 0 ? disagreement : content)));
assert.equal(accepted.status, 'ok', JSON.stringify(accepted));
assert.equal(accepted.usable, true, JSON.stringify(accepted));
assert.ok(accepted.purposes.some(row => row.slot === '交付记录' && row.state === 'supported'));
assert.deepEqual(accepted.handoff.stages.map(row => row.state), ['verified', 'verified', 'verified', 'verified']);
assert.equal(design.usable, false, JSON.stringify(design));
assert.ok(design.purposes.some(row => row.slot === '交付记录' && row.state === 'contrary'), JSON.stringify(design));
assert.deepEqual(design.handoff.firstDifferences.map(row => [row.stage, row.slot]), [['receive', '交付记录']]);
assert.equal(limited.usable, false, JSON.stringify(limited));
assert.match(JSON.stringify(limited.gaps), /阶段|作用点/);
process.stdout.write(JSON.stringify({ design, accepted, limited }) + '\n');
