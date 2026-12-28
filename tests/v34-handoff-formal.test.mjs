import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { load } from './fixtures/v32/workspace.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kb-formal-handoff-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const archive = packageWorkspace(temp);

test('the first replacement of a formal clause reports the removed wording once', async () => {
  const fixture = createTrial(join(temp, 'fixture'), archive);
  const { renderRecord } = await load(fixture.w, 'knowledge/format');
  const earlier = '超限拒绝发放，逾期除外。';
  const revised = '超限拒绝发放。';
  const neighbor = '每份领用记录保留原申请号。';
  const record = 'object.issuing';
  const proof = 'evidence.issuing';
  const unit = { kind: 'observation', scope: '发放', evidence: [proof] };
  const folder = join(fixture.k, 'kb');
  mkdirSync(folder);
  for (const page of [
    { id: proof, name: '正式登记规程', type: 'Evidence', evidence: [], source: 'office', version: 'accepted', location: '登记规程' },
    { id: record, name: '设备领用发放', type: 'Capability', evidence: [proof], claims: [
      { ...unit, id: 'limit', label: '限值', text: earlier }, { ...unit, id: 'tracking', label: '申请号', text: neighbor },
    ] },
  ]) writeFileSync(join(folder, page.id + '.md'), renderRecord(page));
  fixture.git('add', '--', 'kb');
  fixture.git('commit', '-qm', 'Adopt the existing procedure');
  const formal = fixture.git('rev-parse', 'HEAD').toString().trim();
  writeFileSync(join(fixture.publicRoot, 'office.txt'), '# 发放规程\n' + revised + '\n' + neighbor + '\n');

  const { task, next: { item } } = fixture.init();
  const source = fixture.observation({ task, next: { item } }, 'office', '2-2');
  const review = fixture.run(['review', task]);
  const target = review.writeReferences.find(entry => entry.kind === 'claim' && entry.name === earlier)?.ref;
  assert.ok(target);
  const saved = fixture.run(['write', task, '--request-file', '-'], {
    request: 'revise-formal-clause', at: review.writeRevision, mode: 'apply', intents: [
      { id: 'shorten', op: 'replace', item, target, text: revised, basis: [source.evidence] },
    ],
  });
  assert.equal(saved.result, 'saved', JSON.stringify(saved));
  assert.ok(saved.delta.some(row => row.before?.claims?.some(clause => clause.text === earlier) &&
    row.after?.claims?.some(clause => clause.text === revised)));
  const page = fixture.run(['try-read', task, '--check', '--section', '/items']);
  const items = page.review.records.map(row => row.value);
  const changes = items.filter(row => row.before?.text === earlier);
  assert.equal(changes.length, 1, JSON.stringify(items));
  assert.equal(changes[0].before.stage, 'formal');
  assert.ok(changes[0].before.ref.startsWith(formal + '/'));
  assert.equal(changes[0].after.text, revised);
  assert.equal(changes[0].observation, 'different');
  assert.ok(!items.some(row => row.before?.text === neighbor));
});

test('a second authored rule replacement compares the two consecutive W clauses', async () => {
  const fixture = createTrial(join(temp, 'rule-chain'), archive);
  const { run, git } = fixture;
  const { renderRecord } = await load(fixture.w, 'knowledge/format');
  const control = 'object.delivery';
  const use = 'use.pickup';
  const proof = 'evidence.delivery';
  const rule = 'rule.issuing';
  const scope = '发放方式和交付记录';
  const event = '发放设备';
  const stateless = '交付记录只随发放方式区分';
  const folder = join(fixture.k, 'kb');
  mkdirSync(folder);
  for (const page of [
    { id: proof, name: '正式交付办法', type: 'Evidence', evidence: [], source: 'office', version: 'accepted', location: '交付规程' },
    { id: control, name: '设备交付', type: 'Capability', evidence: [proof],
      identity: { namespace: 'handoff', key: 'delivery', period: 'initial' } },
    { id: use, name: '设备领用', type: 'Scenario', evidence: [proof], links: [
      { id: 'pickup', kind: 'observation', rel: 'uses', to: control, scope, evidence: [proof] },
    ] },
    { id: rule, name: '交付记录', type: 'BusinessRule', controls: control, stateless, evidence: [proof], claims: [
      { id: 'official', label: '自助柜记录', text: '自助柜生成电子交付记录。', kind: 'observation', scope, event,
        applies_to: [use], when: { 方式: '自助柜' }, effect: { 交付记录: '电子' }, evidence: [proof] },
    ] },
  ]) writeFileSync(join(folder, page.id + '.md'), renderRecord(page));
  git('add', '--', 'kb');
  git('commit', '-qm', 'Adopt the initial delivery rule');
  writeFileSync(join(fixture.publicRoot, 'office.txt'), [
    '# 设备交付办法',
    '发放设备的方式有自助柜、窗口和代领。',
    '方式 = 窗口，交付记录 = 电子。',
    '方式 = 代领，交付记录 = 电子。',
    '',
  ].join('\n'));
  const started = fixture.init();
  const { task, next: { item } } = started;
  const basis = line => [fixture.observation(started, 'office', `${line}-${line}`).evidence];
  const [action, window, delegated] = [2, 3, 4].map(basis);
  const review = () => run(['review', task]);
  const initial = review();
  const target = initial.writeReferences.find(row => row.kind === 'object' && row.name === '设备交付')?.ref;
  const formal = initial.writeReferences.find(row => row.kind === 'rule' && row.name === '自助柜生成电子交付记录。')?.ref;
  assert.ok(target && formal, JSON.stringify(initial.writeReferences));
  const inventory = { op: 'inventory', group: 'delivery', item, event, scope, target };
  const write = (request, at, intents) => run(['write', task, '--request-file', '-'], { request, at, mode: 'apply', intents });
  const read = () => run(['try-read', task, '--check', '--section', '/items']).review.records.map(row => row.value);
  const first = write('first-rule-edit', initial.writeRevision, [
    { id: 'action', ...inventory, entry: 'action', axis: ['方式 = 自助柜, 窗口, 代领'], basis: action },
    { id: 'stateless', ...inventory, entry: 'state', state: 'stateless', reason: stateless, basis: action },
    { id: 'window', ...inventory, entry: 'exit', when: ['方式 = 窗口'], effect: ['交付记录 = 电子'], basis: window },
    { id: 'delegated', ...inventory, entry: 'exit', when: ['方式 = 代领'], effect: ['交付记录 = 电子'], basis: delegated },
    { id: 'new-rule', op: 'replace', group: 'delivery', item, target: formal, exit: '@window', when: ['方式 = 窗口'], basis: window,
      text: '窗口生成电子交付记录。' },
  ]);
  assert.equal(first.result, 'saved', JSON.stringify(first.items));
  const firstDiff = read().find(row => row.before?.stage === 'formal' && row.before?.id === rule + '/official');
  assert.equal(firstDiff?.after.fields.when.方式, '窗口');
  assert.ok(firstDiff.after.changed.includes('when'));
  const second = write('second-rule-edit', review().writeRevision, [
    { id: 'new-rule', op: 'replace', item, target: first.items.find(row => row.id === 'new-rule').ref,
      exit: first.items.find(row => row.id === 'delegated').ref, when: ['方式 = 代领'], basis: delegated,
      text: '代领生成电子交付记录。' },
  ]);
  assert.equal(second.result, 'saved', JSON.stringify(second.items));
  const changes = read().filter(row => row.before?.id === firstDiff.after.id);
  assert.equal(changes.length, 1, JSON.stringify(changes));
  assert.equal(changes[0].observation, 'different', JSON.stringify(changes));
  assert.equal(changes[0].before.stage, 'previous_candidate');
  assert.equal(changes[0].before.fields.when.方式, '窗口');
  assert.equal(changes[0].after.fields.when.方式, '代领');
  assert.ok(changes[0].after.changed.includes('when'));
});
