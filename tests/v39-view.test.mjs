import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const directory = mkdtempSync(join(tmpdir(), 'kb-v39-view-'));
after(() => rmSync(directory, { recursive: true, force: true }));
buildWorkspace(directory);
const kit = path => import(pathToFileURL(join(directory, 'kit', path + '.mjs')).href);
const { readUseCheck } = await kit('api/use-check-workspace');
const { advanceUseCheck, presentUseCheck, useCheckPage } = await kit('app/production/use-check');
const { digest } = await kit('shared/values');

const task = 'sample-task';
const evidence = 'e'.repeat(64);
const precise = 'a'.repeat(64);
const other = 'b'.repeat(64);
const read = { command: 'read', sources: [], apply: false };
const positions = { source: 'notes', path: 'sorting.mjs', version: 'fixed-member', snapshot: 'fixed-source' };
const condition = 'if (!chosen || !desk.ready) return null;';
const action = 'return archive(assemble(chosen));';
const distinction = '当前取值用于判断，并进入下一次办理。实际选择条件仍待核。';
const response = (rows, probes) => {
  const content = rows.join('\n');
  const at = { ...positions, lines: `20-${19 + rows.length}`, digest: digest(content) };
  return { task, evidence, result: 'ok', content, current: { state: 'read', at, probes } };
};
const site = (lines, role, raw) => ({ ...positions, lines, role, digest: raw && digest(raw) });
const opportunity = (id, sites, relation) => ({ id, relation, probe: {
  sites, reason: '取值与用途', distinction, limitations: ['提供者的实际实现待核。'], direction: 'input',
} });

test('a normal local read quotes the exact condition and use, and uses the visible probe ID in the command', () => {
  const picked = opportunity(precise, [site('21-21', '决定点', condition), site('22-22', '实际使用', action)], 'private-relation-token');
  const generic = opportunity(other, [site('20-20', '登记', '// 核对 “入口”')]);
  const raw = response(['// 核对 “入口”', condition, action], [picked, generic]);
  const summary = readUseCheck(read, raw, true);
  const fact = summary.items.find(row => row.id === precise);
  assert.deepEqual(fact.after.excerpts, [{ role: '决定点', original: condition }, { role: '实际使用', original: action }]);
  assert.deepEqual(fact.probe.sites, picked.probe.sites);
  const suggestion = summary.next.find(row => row.items.includes(precise));
  assert.ok(suggestion.reason.includes(`kb.cmd try-read ${task} --check --evidence ${evidence} --probe ${precise} --json`));
  for (const rawOrPrivate of [condition, action, raw.current.at.path, picked.relation]) {
    assert.ok(!suggestion.reason.includes(rawOrPrivate));
  }
  assert.ok(readUseCheck(read, raw, false).items.find(row => row.id === precise).after.excerpts[0].original === condition);
  assert.ok(readUseCheck(read, raw, false).next.every(row => !row.reason.includes('kb.cmd')));
  const onlyRange = readUseCheck(read, response([condition, action], [opportunity(other,
    [site('20-20', '决定点', condition), site('21-21', '实际使用', action)])]), true);
  assert.ok(onlyRange.next[0].reason.includes(`--evidence ${evidence} --json`));
  assert.ok(!onlyRange.next[0].reason.includes('--probe'));
  const sameLines = readUseCheck(read, response(['// 核对 “入口”', condition, action],
    [picked, opportunity(other, picked.probe.sites, 'second-operation')]), true);
  for (const id of [precise, other]) assert.ok(sameLines.next.some(row => row.items[0] === id && row.reason.includes(`--probe ${id}`)));
  const quiet = presentUseCheck(sameLines, false);
  assert.deepEqual(quiet.items, sameLines.items);
  assert.deepEqual(quiet.next.map(row => row.kind), ['read']);
});

test('excerpts retain their roles and full ranges, with long or out-of-scope source excluded from exact suggestions', () => {
  const long = `if (${Array.from({ length: 230 }, (_, i) => `flags[${i}]`).join(' && ')}) return;`;
  const picked = opportunity(precise, [site('20-20', '决定点', long), site('21-21', '实际使用', action)], 'local-operation');
  const raw = response([long, action], [picked]);
  const summary = readUseCheck(read, raw, true);
  const fact = summary.items.find(row => row.id === precise);
  assert.equal(fact.after.clipped, true);
  assert.deepEqual(JSON.parse(JSON.stringify(fact.after.excerpts)), [{ role: '决定点' }, { role: '实际使用', original: action }]);
  assert.equal(fact.probe.sites[0].lines, '20-20');
  assert.ok(summary.next.some(row => row.reason.includes(`--probe ${precise}`)));

  const outside = opportunity(other, [{ ...site('19-19', '不可见'), path: 'private.mjs' }], 'foreign');
  const restricted = readUseCheck(read, response([long, action], [outside]), true);
  assert.ok(!JSON.stringify(restricted).includes('private.mjs'));
  assert.ok(restricted.next.every(row => !row.reason.includes('--probe')));
});

test('an exact continuation keeps the selected partial result and its detail beside a real difference', () => {
  const picked = opportunity(precise, [site('21-21', '决定点', condition)], 'selected-operation');
  const selected = { id: 'selected-result', kind: 'source', basis: 'source', observation: 'incomplete', support: 'literal',
    coverage: 'limited', summary: '已核本段的决定点，提供者尚未取得。', refs: [evidence], position: picked.probe.sites[0],
    probe: picked.probe, after: { preciseSelection: { ref: evidence, probe: precise, item: 'work-item' },
      excerpts: [{ role: '决定点', original: condition }], clipped: true } };
  const unrelated = { ...selected, id: 'independent-probe', observation: 'present', after: undefined };
  const difference = { id: 'delivery-change', kind: 'contract', basis: 'actual', observation: 'different', support: 'literal',
    summary: '已交付的取值不同。', refs: ['receipt/reference'], coverage: 'complete', before: { value: 1 }, after: { value: 2 } };
  const binding = { workspace: 'fixture', task, scope: 'current', subject: { kind: 'candidate' }, revision: 'current-view' };
  const check = { binding, at: 'current-at', input: 'selected-input', coverage: 'limited', capabilities: ['agent', 'read'], remaining: 1,
    pendingSources: ['remaining'], actions: [difference, selected, unrelated].map(row => ({
      kind: 'agent', id: row.id, reason: row.summary,
    })) };
  const run = advanceUseCheck({ ...check, items: [difference, unrelated, selected] });
  const summary = presentUseCheck(run.summary, true);
  assert.deepEqual(summary.items.slice(0, 2).map(item => item.id), [difference.id, selected.id]);
  assert.equal(summary.items[1].observation, 'incomplete');
  const locate = summary.next.flatMap(row => row.locate ?? []).find(row => row.id === selected.id);
  assert.ok(locate);
  const found = Object.fromEntries(useCheckPage(binding, run, locate).review.records.map(row => [row.key, row.value]));
  assert.deepEqual(found.after, selected.after);
  assert.equal(summary.counts.compared, 1);
  assert.ok(summary.nextCursor);

  const restricted = advanceUseCheck({ ...check, items: [difference, unrelated, { ...selected, coverage: 'denied' }] });
  assert.ok(!JSON.stringify(restricted.summary).includes(selected.id));
  const limit = { ...selected, observation: 'unobserved', support: 'unknown', refs: [], position: undefined, probe: undefined,
    summary: '本批尚未取得选中原件。', after: { preciseSelection: selected.after.preciseSelection } };
  const limited = advanceUseCheck({ ...check, items: [difference, unrelated, limit] });
  assert.equal(limited.summary.items[1].summary, limit.summary);
  assert.equal(limited.summary.items[1].position, undefined);
});

test('the ordinary read command leads back to the selected condition and use after another operation is read', async t => {
  const { assemble } = await kit('api/workspace');
  const work = join(directory, 'workspace');
  const source = join(directory, 'source');
  const knowledge = join(directory, 'knowledge');
  const hooks = join(directory, 'hooks');
  for (const path of [source, knowledge, hooks]) mkdirSync(path);
  const guide = join('.agents', 'kb', 'guide.md');
  mkdirSync(join(work, '.agents', 'kb'), { recursive: true });
  copyFileSync(join(directory, guide), join(work, guide));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', ...args], { cwd: knowledge, env });
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  git('commit', '-qm', 'Start isolated knowledge', '--allow-empty');
  const path = 'dispatch.mjs';
  const gate = 'if (qualify(form)) {';
  const use = 'return forward(pass.number);';
  const implementation = 'return form.signed && form.ready;';
  const creation = 'return { number: form.number };';
  const settle = [
    'function settle(order, store) {', '  const level = order.level;', '  if (level > 2) {',
    '    store.fast(level);', '    return true;', '  }', '  store.slow(level);', '  return true;', '}',
  ];
  const originals = [
    'export function dispatch(form) {', `  ${gate}`, '    const pass = issue(form);', `    ${use}`, '  }', '  return null;', '}',
    'export function preview(view) {', '  if (isReady(view)) {', '    const card = design(view);', '    return render(card);', '  }',
    '  return null;', '}',
    'function qualify(form) {', `  ${implementation}`, '}', 'function issue(form) {', `  ${creation}`, '}',
    'function isReady(view) { return !!view.theme; }', 'function design(view) { return { tone: view.theme }; }',
  ];
  writeFileSync(join(source, path), [...originals, ...settle].join('\n') + '\n');
  const sdk = assemble(work, { version: 'v39-view' });
  const run = (args, body = '') => sdk(args, typeof body === 'string' ? body : JSON.stringify(body));
  assert.equal(run(['init', '--config-file', '-', '--apply'], { format: 1,
    sources: [{ id: 'original', kind: 'directory', root: source }], knowledge: { id: 'shared', root: knowledge, ref: 'refs/heads/main' },
  }).result, 'applied');
  const started = run(['build', '--source', 'original', '--goal-file', '-'], '核对交接记录与显示');
  const read = lines => run(['read', started.task, '--item', started.next.item, '--source', 'original', '--path', path, '--lines', lines]);
  const first = read('1-7');
  const offered = first.useCheck.next.find(row => row.kind === 'agent' && row.reason.includes('--probe'));
  assert.ok(offered, JSON.stringify(first.useCheck));
  const [local] = offered.items;
  assert.ok(first.current.probes.some(row => row.id === local && row.relation));
  const localItem = first.useCheck.items.find(row => row.id === local);
  assert.ok(localItem.after.excerpts.some(row => row.original?.includes(gate)));
  assert.ok(localItem.after.excerpts.some(row => row.original?.includes(use)));
  assert.ok(!localItem.after.excerpts.some(row => row.original?.includes(implementation)));
  assert.ok(read('8-14').evidence);

  const command = ['try-read', started.task, '--check'];
  const same = run([...command, '--evidence', first.evidence, '--probe', local]);
  assert.equal(same.result, 'ok', JSON.stringify(same));
  const summary = same.useCheck;
  const visible = summary.items.slice();
  for (const next of summary.next) for (const locate of next.locate ?? []) {
    const { review } = run([...command, '--section', locate.section, '--cursor', locate.cursor,
      '--request-file', '-'], { at: summary.at });
    visible.push(Object.fromEntries(review.records.map(row => [row.key, row.value])));
  }
  const text = row => row.after?.excerpts?.map(part => part.original).join('\n') ?? '';
  const selected = visible.find(row => text(row).includes(gate) && text(row).includes(use));
  assert.ok(selected, JSON.stringify(summary).slice(0, 3800));
  assert.ok(text(selected).includes(implementation) || text(selected).includes(creation));
  assert.ok(!text(selected).includes('return render(card);'));

  await t.test('a command offered from inside a function body replays the same local operation', () => {
    const task = run(['build', '--source', 'original', '--goal-file', '-'], '核对按等级分流的条件');
    const from = originals.length + 2;
    const to = originals.length + 8;
    const first = run(['read', task.task, '--item', task.next.item, '--source', 'original', '--path', path, '--lines', `${from}-${to}`]);
    const offered = first.useCheck.next.find(row => row.kind === 'agent' && row.reason.includes('--probe'));
    assert.ok(offered, JSON.stringify(first.useCheck));
    const [local] = offered.items;
    const shown = first.useCheck.items.find(row => row.id === local);
    assert.ok(first.current.probes.some(row => row.id === local && row.relation));
    assert.ok(text(shown).includes('const level = order.level;'));
    assert.ok(text(shown).includes('if (level > 2)'));
    const uses = ['store.fast(level);', 'store.slow(level);'].filter(use => text(shown).includes(use));
    assert.equal(uses.length, 1, JSON.stringify(shown));
    assert.ok(!text(shown).includes(settle[0]));
    for (const site of shown.probe.sites) {
      const [start, end] = site.lines.split('-').map(Number);
      assert.equal(site.path, path);
      assert.ok(start >= from && end <= to);
    }
    const call = /kb\.cmd (try-read [\w-]+ --check --evidence [a-f0-9]{64} --probe [a-f0-9]{64} --json)/u.exec(offered.reason);
    assert.ok(call);
    const args = call[1].split(' ');
    assert.deepEqual(args, ['try-read', task.task, '--check', '--evidence', first.evidence, '--probe', local, '--json']);
    const followed = run(args);
    assert.equal(followed.result, 'ok', JSON.stringify(followed));
    const check = followed.useCheck;
    const visible = check.items.slice();
    for (const next of check.next) for (const location of next.locate ?? []) {
      const { review } = run(['try-read', task.task, '--check', '--section', location.section, '--cursor', location.cursor,
        '--request-file', '-'], { at: check.at });
      visible.push(Object.fromEntries(review.records.map(row => [row.key, row.value])));
    }
    const result = visible.find(row => row.after?.preciseSelection?.probe === local);
    assert.ok(result, JSON.stringify(check));
    assert.equal(result.after.preciseSelection.ref, first.evidence);
    assert.ok(text(result).includes('if (level > 2)'));
    assert.ok(text(result).includes(uses[0]));
    assert.ok(!text(result).includes(settle[0]));
    assert.match(result.summary, /(?:实现|对端).*(?:待核|待查)|(?:尚未|没有).*对端/u);
  });
});
