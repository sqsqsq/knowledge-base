import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const directory = mkdtempSync(join(tmpdir(), 'kb-v38-view-'));
after(() => rmSync(directory, { recursive: true, force: true }));
buildWorkspace(directory);
const { actualUseCheckItems, advanceUseCheck, presentUseCheck, useCheckPage } =
  await import(pathToFileURL(join(directory, 'kit/app/production/use-check.mjs')).href);
const { observeUseCheckSources } = await import(pathToFileURL(join(directory, 'kit/app/production/use-check-sources.mjs')).href);
const { digest } = await import(pathToFileURL(join(directory, 'kit/shared/values.mjs')).href);

const binding = { workspace: 'W', task: 'active', scope: 'desk', subject: { kind: 'baseline' }, revision: 'observed-k' };
const frame = { binding, at: 'maintenance', input: 'same-input', coverage: 'limited', capabilities: ['read', 'agent'] };
const action = item => ({ id: item.id, kind: 'agent', reason: item.summary });
const formal = 'a'.repeat(40);
const member = `${formal}/object.bundle/ready`;
const proof = `${formal}/evidence.routing`;

function version(id, text, evidence = proof) {
  return { id, kind: 'source', basis: 'source', observation: 'incomplete', support: 'literal', coverage: 'limited',
    summary: '当前获准目录内尚无同版依据，旧说法有待复核。', refs: [member, evidence],
    before: { ref: member, text }, after: { source: 'binder', versionStatus: 'no_current_match' } };
}

function probe(id, direction, original) {
  const sites = [`${id}.mjs`, `${id}-use.mjs`].map((path, i) => ({
    source: 'binder', path, snapshot: 'fixed', version: 'observed', lines: '2-3', role: i ? '已核对端' : '已读起点',
  }));
  return { id, kind: 'source', basis: 'source', observation: 'present', support: 'computed', coverage: 'limited',
    position: sites[0], summary: '从本次所读位置核对实际条件。', refs: [],
    probe: { direction, reason: id, distinction: original, sites, limitations: [] },
    after: { excerpts: sites.map(({ role }) => ({ role, original })) } };
}

const change = { id: 'change', kind: 'contract', basis: 'actual', observation: 'different', support: 'literal',
  summary: '交付回执中的分拣位已经不同。', refs: ['record/receipt'], coverage: 'complete',
  before: { value: 'East' }, after: { value: 'West' } };
const answer = { id: 'answer', kind: 'readback', basis: 'author_check', observation: 'present', support: 'literal',
  summary: '原问题的实际读回。', refs: [member], questionId: 'original',
  after: { route: 'natural', fragments: [{ text: '封套有编号或签字时可登记。', member }] } };

test('a saturated maintenance reply exposes one actual old statement and a single hop without displacing the original work', () => {
  const text = '封套有编号或签字时可登记。' + '交接登记保留封套上的原字。'.repeat(75);
  const old = version('basis-new-look', text);
  const duplicate = version('basis-duplicate', text, `${formal}/evidence.alternate`);
  const hidden = { ...version('hidden-member', '不可见的说明'), coverage: 'denied' };
  const stale = { ...version('obsolete-member', '过期的说明'), coverage: 'wrong_version' };
  const main = probe('main', 'effect', 'return ticket.valid && tray.open;');
  const side = probe('side', 'input', 'const tray = slots.find(slot => slot.open);');
  const witnesses = ['input-one', 'input-two'].map(id => ({ id, kind: 'source', basis: 'source', observation: 'different',
    support: 'computed', coverage: 'limited', summary: '相同返回前经过不同动作。', refs: [id],
    position: { source: 'binder', snapshot: 'fixed', path: `${id}.mjs`, lines: '1-1' } }));
  const actual = actualUseCheckItems(binding, [{ id: 'accepted', receipt: 'shelf/received', version: 'observed-k',
    location: '/accepted/label', coverage: 'complete', projection: { slot: 'label', state: 'present', value: 'ok' } }])[0];
  const offered = [change, main, old, duplicate, side, hidden, stale];
  const run = advanceUseCheck({ ...frame, remaining: 1, pendingSources: ['original-read'], items: [...offered, actual, answer, ...witnesses],
    actions: offered.map(action) });
  const summary = presentUseCheck(run.summary, true);
  assert.ok(summary.nextCursor);
  assert.ok(summary.next.length <= 4 && summary.items.length <= 6);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 32 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(summary.items)) <= 24 * 1024);
  const ids = summary.next.flatMap(row => row.items);
  assert.deepEqual(new Set(ids), new Set([change.id, main.id, side.id, old.id]));
  for (const item of [change, main, side, answer, actual]) assert.ok(summary.items.some(row => row.id === item.id), item.id);
  const visible = summary.items.filter(row => row.after?.versionStatus === 'no_current_match');
  assert.deepEqual(visible.map(row => row.id), [old.id]);
  const [warning] = visible;
  assert.ok(text.startsWith(warning.before.text));
  assert.ok(warning.before.text.startsWith('封套有编号或签字时可登记。'));
  assert.equal(warning.before.ref, member);
  assert.equal(warning.before.clipped, true);
  assert.ok(warning.refs.includes(proof));
  const locate = summary.next.flatMap(row => row.locate ?? []).find(row => row.id === old.id);
  assert.ok(locate);
  const detail = useCheckPage(binding, run, locate).review.records.find(row => row.key === 'before');
  assert.equal(detail.value.text, text);
  assert.ok(run.items.some(row => row.id === duplicate.id));
  assert.ok(!JSON.stringify(run).includes(hidden.id) && !JSON.stringify(run).includes(stale.id));
  assert.equal(summary.counts.compared, 1);
  const quiet = presentUseCheck(run.summary, false);
  assert.deepEqual(quiet.items, summary.items);
  assert.deepEqual(quiet.next.map(row => row.kind), ['read']);
  assert.equal(quiet.nextCursor, summary.nextCursor);
});

test('the version observation has no business comparison credit and stays in its authorized subject', () => {
  const hint = { ...version('mismatch', '封套有编号或签字时可登记。'), observation: 'present', coverage: 'complete', outcome: 'supported' };
  const run = advanceUseCheck({ ...frame, items: [hint], actions: [action(hint)], compared: [hint.id], remaining: 0 });
  assert.equal(run.summary.counts.compared, 0);
  assert.equal(run.summary.items[0].outcome, 'unknown');
  for (const next of [{ ...binding, scope: 'restricted' }, { ...binding, subject: { kind: 'candidate' } }]) {
    assert.throws(() => useCheckPage(next, run, { section: '/items' }), { result: 'out_of_scope' });
    const fresh = advanceUseCheck({ ...frame, binding: next, previous: run, items: [], remaining: 0 });
    assert.deepEqual(fresh.items, []);
  }
});

test('an unverified version scope keeps the old commitment and a qualified locator under action limits', () => {
  const original = '封套有编号或签字时可登记。' + '交接时登记办理人。'.repeat(70);
  const basis = version('scope', original);
  const inquiry = { ...basis, observation: 'present', coverage: 'complete', outcome: 'supported',
    summary: '旧依据的版本层级未核实，请按当前原件核对。',
    after: { ...basis.after, versionStatus: 'unverified_scope', version: 'd'.repeat(64),
      associations: [{ ref: member, evidence: [proof] }] } };
  const primary = probe('main', 'effect', 'return ticket.valid;');
  const secondary = probe('side', 'input', 'const tray = slots.find(slot => slot.open);');
  const items = [change, primary, inquiry, secondary];
  const run = advanceUseCheck({ ...frame, items, actions: items.map(action), compared: [inquiry.id],
    remaining: 1, pendingSources: ['next'] });
  const summary = presentUseCheck(run.summary, true);
  const visible = summary.items.find(row => row.id === inquiry.id);
  assert.equal(visible?.after?.versionStatus, 'unverified_scope');
  assert.equal(visible.before.ref, member);
  assert.ok(original.startsWith(visible.before.text));
  assert.equal(visible.outcome, 'unknown');
  assert.equal(summary.counts.compared, 1);
  const entry = summary.next.find(row => row.items.includes(inquiry.id));
  assert.match(entry.reason, /版本层级待核/);
  assert.ok(summary.next.length <= 4);
  const { review } = useCheckPage(binding, run, entry.locate.find(row => row.id === inquiry.id));
  assert.equal(review.records.find(row => row.key === 'before').value.text, original);
  const quiet = presentUseCheck(run.summary, false);
  assert.deepEqual(quiet.items, summary.items);
  assert.deepEqual(quiet.next.map(row => row.kind), ['read']);
});

test('the old basis has a directly visible reread or an exact locator alongside the version inquiry', () => {
  const original = '封套有编号或签字时可登记。';
  const oldVersion = 'd'.repeat(64);
  const proofId = proof.split('/').at(-1);
  const position = { source: 'binder', path: 'intake.txt', lines: '3-3', snapshot: 'fixed', version: 'amended', digest: digest(original) };
  const source = { ref: 'current-handle', position };
  const reread = observeUseCheckSources({
    origins: [{ source, evidence: proofId, predecessor: { id: proofId, ref: proof, version: oldVersion, digest: position.digest } }],
    read: () => ({ result: 'ok', position, content: original }),
  }).items[0];
  assert.equal(reread.after.versionStatus, 'changed_same_fragment');
  const issue = version('version', original);
  const primary = probe('0-current', 'effect', 'return ticket.checked;');
  const short = advanceUseCheck({ ...frame, items: [issue, primary, reread], actions: [issue, primary].map(action), remaining: 0 });
  const visible = short.summary.items.find(row => row.id === reread.id);
  assert.equal(visible?.after?.original, original);
  assert.deepEqual(visible.position, position);
  const matchedAnswer = { ...answer, refs: [member, proof] };
  const withoutInquiry = advanceUseCheck({ ...frame, items: [primary, reread, matchedAnswer], actions: [action(primary)], remaining: 0 });
  assert.equal(withoutInquiry.summary.items.find(row => row.id === reread.id)?.after?.versionStatus, 'changed_same_fragment');

  const side = probe('secondary', 'input', 'const tray = slots.find(slot => slot.open);');
  const actual = actualUseCheckItems(binding, [{ id: 'delivered', receipt: 'shelf/received', version: 'observed-k',
    location: '/accepted/label', coverage: 'complete', projection: { slot: 'label', state: 'present', value: 'ok' } }])[0];
  const full = advanceUseCheck({ ...frame, items: [change, actual, answer, issue, primary, side, reread],
    actions: [change, issue, primary, side].map(action), remaining: 1, pendingSources: ['next-original'] });
  const summary = presentUseCheck(full.summary, true);
  for (const known of [change, actual, answer, issue, primary, side]) assert.ok(summary.items.some(row => row.id === known.id));
  assert.ok(summary.next.length <= 4);
  const locate = summary.next.flatMap(row => row.locate ?? []).find(row => row.id === reread.id);
  assert.ok(locate);
  const found = Object.fromEntries(useCheckPage(binding, full, locate).review.records.map(row => [row.key, row.value]));
  assert.equal(found.after.original, original);
  assert.equal(found.after.oldVersion, oldVersion);
  assert.equal(found.after.currentVersion, position.version);
  assert.equal(summary.counts.compared, 1);
});

test('a changed old fragment takes precedence over an unchanged fragment from the same version inquiry', () => {
  const oldVersion = 'd'.repeat(64);
  const changedProof = `${formal}/evidence.admission`;
  const original = '封套有编号或签字时可登记。';
  const amended = '封套有编号且签字时可登记。';
  const witness = (id, ref, before, content, lines) => {
    const position = { source: 'binder', path: 'intake.txt', lines, snapshot: 'current', version: 'amended', digest: digest(content) };
    const evidence = ref.split('/').at(-1);
    const batch = observeUseCheckSources({
      origins: [{ source: { ref: id, position }, evidence, predecessor: { id: evidence, ref, version: oldVersion, digest: digest(before) } }],
      read: () => ({ result: 'ok', position, content }),
    });
    return { ...batch.items[0], id };
  };
  const unchanged = witness('0-same', proof, '核对外袋编号。', '核对外袋编号。', '2-2');
  const changed = witness('z-changed', changedProof, original, amended, '3-3');
  assert.equal(unchanged.after.versionStatus, 'changed_same_fragment');
  assert.equal(changed.after.versionStatus, 'changed_fragment');
  const primary = probe('a-current', 'effect', 'return ticket.checked;');
  const readback = { ...answer, refs: [member, proof, changedProof] };
  const issue = { ...version('version', original), refs: [member, proof] };
  for (const version of [issue, undefined]) {
    const notices = version ? [version] : [];
    const run = advanceUseCheck({ ...frame, items: [readback, primary, unchanged, changed, ...notices],
      actions: [primary, ...notices].map(action), remaining: 0 });
    const visible = run.summary.items.find(item => item.id === changed.id);
    assert.equal(visible?.after?.original, amended);
    assert.deepEqual(visible.position, changed.position);
    assert.equal(visible.after.versionStatus, 'changed_fragment');
    assert.equal(run.summary.counts.compared, 0);
    assert.ok(run.summary.items.some(item => item.id === primary.id));
    assert.ok(run.items.some(item => item.id === unchanged.id && item.after.versionStatus === 'changed_same_fragment'));
  }
});

test('a normal successor in an authorized directory selection exposes the changed cited fragment up front', async () => {
  const { assemble } = await import(pathToFileURL(join(directory, 'kit/api/workspace.mjs')).href);
  const { renderRecord } = await import(pathToFileURL(join(directory, 'kit/knowledge/format.mjs')).href);
  const { storedEvidence } = await import(pathToFileURL(join(directory, 'kit/knowledge/merge.mjs')).href);
  const source = 'records';
  const path = 'intake.txt';
  const name = '整理封套规则';
  const earlier = '封套有编号或签字时进入清点格。';
  const amended = '封套有编号且签字时进入清点格。';
  const unchanged = '离开清点格时登记外袋号码。';
  const originals = join(directory, 'source');
  const target = join(directory, 'knowledge');
  const hooks = join(directory, 'hooks');
  const work = join(directory, 'workspace');
  for (const root of [originals, target, hooks]) mkdirSync(root);
  mkdirSync(join(work, '.agents', 'kb'), { recursive: true });
  copyFileSync(join(directory, '.agents', 'kb', 'guide.md'), join(work, '.agents', 'kb', 'guide.md'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', ...args],
    { cwd: target, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  git('commit', '-qm', 'Start isolated K', '--allow-empty');
  const material = join(originals, path);
  writeFileSync(material, `${name}\n${unchanged}\n${earlier}\n`);
  const workspace = assemble(work, { version: 'v38-picked-directory', source: () => ({ version: 'scope', paths: [path] }) });
  const run = (args, input = '') => workspace(args, typeof input === 'string' ? input : JSON.stringify(input));
  const config = { format: 1, sources: [{ id: source, kind: 'directory', root: originals }],
    knowledge: { id: 'shared', root: target, ref: 'refs/heads/main' } };
  assert.equal(run(['init', '--config-file', '-', '--apply'], config).result, 'applied');
  const build = (...previous) => run(['build', '--source', source, '--goal-file', '-', ...previous], `说明${name}`);
  const before = build();
  const proofs = ['2-2', '3-3'].map(lines => {
    const reply = run(['read', before.task, '--item', before.next.item, '--source', source, '--path', path, '--lines', lines]);
    assert.ok(reply.evidence);
    return storedEvidence({ id: reply.evidence, ...reply.verified });
  });
  const records = join(target, 'kb');
  mkdirSync(records);
  const fields = [unchanged, earlier].map((text, i) => ({ id: 'detail-' + i, name: '登记步骤 ' + i,
    text, kind: 'observation', scope: '封套', value: '按原文', evidence: [proofs[i].id] }));
  for (const row of [...proofs, { id: 'object.sleeve', type: 'Capability', name, evidence: [], fields }]) {
    writeFileSync(join(records, row.id + '.md'), renderRecord(row));
  }
  git('add', '--', 'kb');
  git('commit', '-qm', 'Adopt synthetic source-backed statements');
  writeFileSync(material, `${name}\n${unchanged}\n${amended}\n`);
  const successor = build('--previous', before.task);
  const summary = successor.useCheck;
  const command = ['try-read', successor.task, '--check'];
  const selector = { at: summary.at };
  const page = run([...command, '--section', '/items', '--request-file', '-'], selector);
  const items = page.review.records.map(row => row.value);
  assert.ok(items.every(item => !['no_current_match', 'unverified_scope'].includes(item.after?.versionStatus)));
  const same = items.find(item => item.after?.predecessorEvidence === proofs[0].id);
  const different = items.find(item => item.after?.predecessorEvidence === proofs[1].id);
  assert.equal(same?.after?.versionStatus, 'changed_same_fragment');
  assert.equal(different?.after?.versionStatus, 'changed_fragment');
  const locate = summary.next.flatMap(row => row.locate ?? []).find(row => row.id === different.id);
  const shown = locate ? Object.fromEntries(run([...command, '--section', locate.section, '--cursor', locate.cursor,
    '--request-file', '-'], selector).review.records.map(row => [row.key, row.value])) : summary.items.find(row => row.id === different.id);
  assert.equal(shown?.id, different.id);
  assert.equal(shown.after.original, amended);
  assert.deepEqual(shown.position, different.position);
  assert.equal(summary.counts.compared, 0);
});

function assertContinuation(versionStatus) {
  const first = version('version', '封套有编号或签字时可登记。');
  first.after.versionStatus = versionStatus;
  first.after.version = 'd'.repeat(64);
  first.after.associations = [{ ref: member, evidence: [proof] }];
  const alternate = `${formal}/object.bundle/collect`;
  const laterProof = `${formal}/evidence.collect`;
  if (versionStatus === 'no_current_match') first.after.predecessorEvidence = ['evidence.routing'];
  const later = { ...first, refs: [alternate, laterProof], before: { ref: alternate, text: '登记后留存签字。' },
    after: { ...first.after, associations: [{ ref: alternate, evidence: [laterProof] }],
      ...(versionStatus === 'no_current_match' && { predecessorEvidence: ['evidence.collect'] }) } };
  const page = { ...later, refs: [...later.refs, ...first.refs],
    after: { ...later.after, associations: [...later.after.associations, ...first.after.associations] } };
  const initial = advanceUseCheck({ ...frame, items: [answer, first], actions: [action(first)], remaining: 1, pendingSources: ['replay'] });
  const answered = advanceUseCheck({ ...frame, previous: initial, items: [], remaining: 1, pendingSources: ['replay'],
    notes: [{ id: first.id, judgment: 'keep', reason: '已登记该版本的复核说明', refs: [proof] }] });
  assert.ok(answered.summary.next.every(row => !row.items.includes(first.id)));
  const continued = advanceUseCheck({ ...frame, previous: answered, cursor: answered.summary.nextCursor,
    items: [page], actions: [action(page)], remaining: 0 });
  assert.ok(continued.summary.next.every(row => !row.items.includes(first.id)), 'an appended association reopened the same action');
  const maintained = continued.items.find(row => row.id === first.id);
  assert.deepEqual(maintained.before, first.before);
  assert.equal(maintained.after.versionStatus, versionStatus);
  assert.deepEqual(maintained.refs, [member, proof, alternate, laterProof]);
  assert.deepEqual(maintained.after.associations, [first.after.associations[0], later.after.associations[0]]);
  assert.deepEqual(maintained.after.predecessorEvidence,
    versionStatus === 'no_current_match' ? ['evidence.routing', 'evidence.collect'] : undefined);
  assert.ok(continued.summary.items.some(row => row.id === answer.id));

  const reopened = advanceUseCheck({ ...frame, input: 'new-question', at: 'new-check', previous: continued,
    items: [later], actions: [action(later)], remaining: 0 });
  assert.deepEqual(reopened.items[0].before, later.before);
  assert.deepEqual(reopened.items[0].refs, later.refs);
  assert.deepEqual(reopened.items[0].after.associations, later.after.associations);
  assert.ok(reopened.summary.next.some(row => row.items.includes(later.id)));
  assert.throws(() => advanceUseCheck({ ...frame, binding: { ...binding, scope: 'narrower' }, previous: answered,
    cursor: answered.summary.nextCursor, items: [later], remaining: 0 }), { result: 'stale_input' });
  const withdrawn = advanceUseCheck({ ...frame, previous: answered, cursor: answered.summary.nextCursor,
    items: [{ ...later, coverage: 'denied' }], remaining: 0 });
  assert.ok(!withdrawn.items.some(row => row.id === first.id));
}

test('an authorized continuation appends associations without replacing the natural representative or reopening either inquiry', () => {
  assertContinuation('no_current_match');
  assertContinuation('unverified_scope');
});
