import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { author, load, manage, unpackProducts } from './fixtures/v32/workspace.mjs';

const statements = [
  '漆样挂卡按批次分放。',
  '挂卡编号随盒保留。',
  '不同色阶各用一张隔页。',
  '未干挂卡放在通风层。',
  '试色完成后补记配色编号。',
  '归还挂卡时核对原盒。',
  '破损挂卡单独套袋。',
  '同盒的封签不能移用。',
];

test('ordinary handoff keeps shared wording reachable when many statements cite the same passage', async t => {
  const products = unpackProducts(t);
  const original = join(products.base, 'guide.md');
  const lines = ['# 漆样挂卡', '', ...statements];
  writeFileSync(original, lines.join('\n') + '\n');

  function draft(label, initial) {
    const sandbox = products.sandbox(label);
    const { run } = sandbox;
    sandbox.init([sandbox.source('guide', { 'guide.md': original })]);
    const started = run(['build', '--source', 'guide', '--goal-file', '-'], '漆样挂卡怎样整理和交接？');
    const { task } = started;
    const item = started.next.item;
    const read = run(['read', task, '--item', item, '--source', 'guide', '--path', 'guide.md', '--lines', '1-' + lines.length]);
    assert.ok(read.evidence);
    const api = author(run, task);
    const claims = (batch, target) => batch.map((text, index) => ['claim-' + index, 'claim', {
      item, target, kind: 'observation', scope: '挂卡整理', text, basis: read.evidence,
    }]);
    const written = api.write(api.form('start', [
      ['cards', 'object', { item, name: '漆样挂卡', type: 'Capability', anchor: '漆样挂卡', basis: read.evidence }],
      ...claims(initial, '@cards'),
    ]));
    assert.equal(written.result, 'saved', JSON.stringify(written.items));
    assert.equal(written.items.filter(row => row.status === 'saved').length, initial.length + 1);
    const target = written.items.find(row => row.id === 'cards')?.ref;
    assert.ok(target);
    const add = next => api.write(api.form('append', claims(next, target)));
    const page = (...opts) => run(['review', task, '--section', '/handoff', ...opts]);
    const compare = input => run(['review', task, '--compare-file', '-'], input).peerComparison;
    return { ...sandbox, ...api, add, compare, page, task, item, read };
  }

  const left = draft('left', statements);
  const right = draft('right', statements.slice(0, 4));
  const frozen = left.page();
  const initial = right.page();
  const byText = page => new Map(page.review.records.map(({ value }) => [value.text, value]));
  const leftByText = byText(frozen);
  assert.equal(leftByText.size, 8);
  assert.equal(byText(initial).size, 4);
  assert.notEqual(frozen.review.space, initial.review.space);
  for (const proof of [...leftByText.values(), ...byText(initial).values()].flatMap(member => member.evidence)) {
    assert.equal(proof.path, 'guide.md');
    assert.equal(proof.lines, '1-' + lines.length);
    assert.equal(proof.digest, left.read.digest);
    assert.equal(proof.version, right.read.version);
  }

  await t.test('different wording with matches in two originals survives an extra shared-passage match', async () => {
    const { compareHandoff } = await load(left.w, 'app/production/handoff-comparison');
    const proof = (ref, path, lines, digest = ref) => ({ ref, path, lines, digest, version: 'fixed' });
    const guide = proof('guide-selected', 'guide.md', '6-18');
    const upper = proof('register-upper', 'ledger.md', '5-12');
    const lower = proof('register-lower', 'ledger.md', '25-32');
    const peer = { revision: 'peer', complete: true, members: [{ id: 'entry', ref: 'peer-entry', text: '收件核对记录。',
      evidence: [guide, upper, lower, guide] }] };
    const wide = proof('guide-wide', 'guide.md', '1-40');
    const repeated = proof('guide-overlap', 'guide.md', '8-16');
    const elsewhere = proof('same-bytes', 'ledger.md', '45-52', upper.digest);
    const single = ref => ({ ref, text: `单处记录 ${ref}`, evidence: [wide, wide, repeated, elsewhere] });
    const joint = { ref: 'match-z', text: '登记领取时同核原单和留存号。', evidence: [wide,
      proof('upper-overlap', 'ledger.md', '10-14'), proof('lower-overlap', 'ledger.md', '28-35')] };
    const known = [single('match-a'), single('match-b'), single('match-c')];
    const compare = members => compareHandoff(peer, { revision: 'local', complete: true, members }, 'local')[0];
    assert.ok(compare([...known, joint]).candidates.some(row => row.ref === joint.ref));
    const stillThere = compare([...known, single('match-d'), joint]);
    assert.equal(stillThere.state, 'possible');
    assert.equal(stillThere.moreCandidates, true);
    assert.equal(stillThere.candidates.length, 4);
    assert.ok(stillThere.candidates.some(row => row.ref === joint.ref), JSON.stringify(stillThere.candidates));
    assert.deepEqual(stillThere.candidates[0], { ref: joint.ref, changed: [], textChanged: true });

    const identified = compareHandoff({ ...peer, space: 'local' }, { revision: 'local', complete: true,
      members: [{ ...single('known-member'), id: 'entry' }, joint] }, 'local')[0];
    assert.equal(identified.state, 'different');
    assert.deepEqual(identified.candidates.map(row => row.ref), ['known-member']);
    const fields = { controls: 'object.entry', use: ['use.check'], event: 'review', stage: 'intake', scope: 'incoming' };
    const scoped = { ...peer, members: [{ ...peer.members[0], fields }] };
    const atPoint = { ref: 'actual-point', text: '入登记前逐项核实资料。', fields };
    const current = { revision: 'local', complete: true, members: [...known, single('match-d'), atPoint] };
    const samePoint = compareHandoff(scoped, current, 'local')[0];
    assert.equal(samePoint.state, 'possible');
    assert.equal(samePoint.candidates[0].ref, atPoint.ref);
    assert.equal(compare([]).state, 'peer_only');
    assert.equal(compareHandoff(peer, { revision: 'limited', complete: false, members: [] }, 'local')[0].state, 'scope_limited');
  });

  function assertReachable(result, from, to, expected, more) {
    const peer = byText(from);
    const current = byText(to);
    assert.equal(result.peerRevision, from.review.revision);
    assert.equal(result.currentRevision, to.review.revision);
    assert.equal(result.peerComplete, true);
    assert.equal(result.currentComplete, true);
    const missing = [];
    for (const text of expected) {
      const row = result.records.find(item => item.ref === peer.get(text).ref);
      assert.equal(row?.state, 'possible');
      assert.equal(row.moreCandidates, more);
      assert.ok(row.candidates.length <= 4);
      assert.equal(new Set(row.candidates.map(candidate => candidate.ref)).size, row.candidates.length);
      if (!row.candidates.some(candidate => candidate.ref === current.get(text).ref && candidate.textChanged === false)) missing.push(text);
    }
    assert.deepEqual(missing, [], 'each shared statement must be reachable in its first candidate set');
  }
  assertReachable(right.compare(frozen), frozen, initial, statements.slice(0, 4), undefined);
  const appended = right.add(statements.slice(4));
  assert.equal(appended.result, 'saved', JSON.stringify(appended.items));
  const expanded = right.page();
  assert.equal(byText(expanded).size, 8);
  assert.notEqual(expanded.review.revision, initial.review.revision);
  assertReachable(right.compare(frozen), frozen, expanded, statements, true);
  assertReachable(left.compare(expanded), expanded, frozen, statements, true);
  const secured = await manage(right);
  await assert.rejects(secured.run(['review', right.task, '--compare-file', '-'], JSON.stringify(frozen)), { result: 'out_of_scope' });
});
