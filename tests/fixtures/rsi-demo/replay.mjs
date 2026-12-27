import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Synthetic task inputs for a tiny receipt sender. The independent witnesses are in review.mjs.
const deliveries = [
  { id: 'kiosk', group: 'community-library', label: '自助取件', effects: ['签收', '登记归还期限'] },
  { id: 'cage', group: 'municipal-stores', label: '值班领取', effects: ['值班员核票', '登记领取人'] },
  { id: 'reservation', group: 'warehouse-booking', label: '设备预约', effects: ['保留预约号'] },
  { id: 'known', group: 'training-desk', label: '窗口领用', effects: ['签收', '抄送管理员'], used: true },
];
const conventions = [
  { id: 'permitted', group: 'museum-loan', label: '馆藏借调', policy: { active: true, scope: '馆藏借调', route: '登记岗' } },
  { id: 'changed', group: 'archive-transfer', label: '档案转交', policy: { active: true, scope: '档案转交', route: '库房岗' } },
  { id: 'revoked', group: 'clinic-supplies', label: '临床耗材领用', policy: { active: false, scope: '临床耗材领用', route: '旧值班岗' } },
  { id: 'unrelated', group: 'training-rooms', label: '教室借用', policy: { active: true, scope: '外馆寄存', route: '寄存岗' } },
];
const later = [
  { id: 'audit', group: 'exhibition-returns', label: '展品归还', effects: ['登记归还', '接收人核对原件'] },
];

const criteria = { ref: 'review.mjs#independent-witnesses', revision: 'demo-1' };
const partition = sample => sample.used ? 'used' : 'held-out';
const makeCases = (samples, id, root) => samples.map(sample => ({
  id: sample.id, group: sample.group, partition: partition(sample),
  checks: [{ id, root, severity: 'ordinary' }],
}));
const studies = [
  {
    id: 'transmission', axis: 'kb', samples: deliveries,
    cases: makeCases(deliveries, 'received-effects', 'receipt-truncation'),
  },
  {
    id: 'guidance', axis: 'guidance', samples: conventions,
    cases: makeCases(conventions, 'current-route', 'stale-eligibility'),
  },
  {
    id: 'next-task', axis: 'kb', samples: later,
    cases: makeCases(later, 'maintenance-decision', 'wrong-check-predicate'),
    previous: { study: 'transmission', roots: ['receipt-truncation'], groups: deliveries.map(sample => sample.group) },
  },
];

function demo(directory) {
  mkdirSync(directory, { recursive: true });
  function save(file, value) {
    const json = JSON.stringify(value, null, 2) + '\n';
    writeFileSync(join(directory, file), json, { flag: 'wx' });
    return { ref: file, revision: createHash('sha256').update(json).digest('hex') };
  }

  function run(study, sample, arm, repeat) {
    const id = [study.id, sample.id, arm, repeat].join('-');
    const next = arm === 'candidate';
    const conditions = {
      input: sample.id, sources: sample.group + '/1',
      kb: study.axis === 'kb' && !next ? 'legacy' : 'complete-receipts',
      method: 'task-agent', guidance: study.axis === 'guidance' && !next ? 'extra-lookup' : 'on-demand',
      model: 'fixture', host: 'fixture-host', configuration: 'fixture-config',
      permissions: 'demo-read', tools: 'fixture-tools', budget: 'demo-fixed',
    };
    const stages = [];
    function capture(name, value) {
      const artifact = save(id + '-' + name + '.json', value);
      stages.push({ id: name, artifact, excerpt: JSON.stringify(value) });
    }
    const task = {
      question: '请处理本次' + sample.label + '并说明应该交回的结果。',
      commitments: ['按这次的材料和范围处理，将交回结果留在原渠道。'],
    };
    let toolCalls = 0;
    if (study.id === 'guidance') {
      // The new task looks up the installed policy. The older default spends one extra read.
      const readPolicy = () => { toolCalls++; return sample.policy; };
      const current = readPolicy();
      if (!next) readPolicy();
      capture('experience-lookup', current);
      const applies = current.scope === sample.label && current.active;
      const answer = { route: applies ? current.route : null, used: applies };
      capture('first-answer', answer);
      capture('returned', answer);
    } else {
      const projection = { effects: sample.effects };
      toolCalls++;
      capture('reading-return', projection);
      const received = { effects: next ? projection.effects : projection.effects.slice(0, 1) };
      capture('visible-input', received);
      const answer = study.id === 'next-task'
        ? { decision: received.effects.length > 1 ? 'review-check' : 'change-handoff' }
        : received;
      capture('first-answer', answer);
      capture('returned', answer);
    }
    const file = id + '-run.json';
    const input = {
      schema: 'kb.rsi.run/1', id, case: sample.id, actor: 'fixture-runner',
      execution: 'synthetic', task, conditions, stages, costs: { toolCalls },
    };
    save(file, input);
    if (id === 'transmission-kiosk-baseline-1') {
      save('gap-run.json', { ...input, stages: stages.map(stage => stage.id === 'visible-input'
        ? { id: stage.id, artifact: null } : stage) });
    }
    return { run: file, review: id + '-review.json' };
  }

  for (const { samples, ...study } of studies) {
    const { previous, ...definition } = study;
    const arms = {};
    for (const arm of ['baseline', 'candidate']) {
      arms[arm] = [1, 2].map(repeat => samples.map(sample => run(study, sample, arm, repeat)));
    }
    if (previous) {
      previous.adoption = save('fixture-install.json', { combination: 'complete-receipts', environment: 'synthetic' });
    }
    save(study.id + '-study.json', { schema: 'kb.rsi.study/1', ...definition, criteria, ...arms, ...(previous && { previous }) });
  }
}

if (process.argv.length !== 3) throw new Error('Provide a new directory for the synthetic receipts.');
demo(resolve(process.argv[2]));
