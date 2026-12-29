// Two drafts can hold the same sentences and still tell a reader different things, because a relation is what brings the
// conditions of one object to somebody who asks about another.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

test('two drafts with the same clauses differ in what a relation brings to the reader', () => {
  const text = '开箱验收\n开箱验收使用封签核对。\n封签核对发现封签破损时拒收，完好时进入登记。\n';
  const draft = (shared, rel, extra = '') => {
    const f = open({ 'notice.md': text }, '说明开箱验收的规则', shared ? { shared } : {});
    const [a] = f.write({ type: 'Scenario', name: '开箱验收', kind: 'document' }, '## 办理\n开箱验收前须完成相应核对。\n依据 notice.md#L1-L2\n').body.items;
    const [b] = f.write({ type: 'Capability', name: '封签核对', kind: 'document' }, '## 条件\n封签核对发现封签破损时拒收，完好时进入登记。\n依据 notice.md#L2-L3\n').body.items;
    if (rel) {
      const [from, to] = rel === 'back' ? [b, a] : [a, b];
      const saved = f.call(['write', f.task, '--request-file', '-'], ['request: tie', 'at: ' + f.at(), 'mode: apply', '## l1 link', 'group: g', 'target: ' + from.ref, 'relation: ' + (rel === 'back' ? 'uses' : rel),
        'to: ' + to.ref, ...extra ? ['scope: ' + extra] : [], 'basis: ' + a.evidence[0]].join('\n') + '\n').body;
      assert.equal(saved.result, 'saved', JSON.stringify(saved.gaps));
    }
    const page = f.run(['review', f.task, '--section', '/handoff']);
    return { f, page, compare: input => f.call(['review', f.task, '--compare-file', '-'], input).body };
  };
  const plain = draft();
  const shared = plain.f.knowledge;
  const [tied, back, mention, limited] = [['uses'], ['back'], ['references'], ['uses', '仅限易碎品']].map(args => draft(shared, ...args));
  const seen = (current, peer) => current.compare(peer.page).peerComparison.links;

  assert.deepEqual(seen(plain, tied).records.map(({ from, rel, to, state, brings }) => [from, rel, to, state, brings]), [['开箱验收', 'uses', '封签核对', 'peer_only', 'peer']]);
  assert.deepEqual(seen(tied, plain), { same: 0, records: [] });
  assert.deepEqual(seen(tied, tied), { same: 1, records: [] });
  for (const [current, peer, changed, brings] of [[back, tied, 'direction', 'peer'], [mention, tied, 'rel', 'peer'], [tied, mention, 'rel', 'current'], [limited, tied, 'scope', undefined]]) {
    const { records: [row] } = seen(current, peer);
    assert.deepEqual([row.state, row.candidates[0].changed[0], row.brings], ['different', changed, brings]);
  }

  const { peerComparison, next } = plain.compare(tied.page);
  assert.deepEqual(peerComparison.peer, { workspace: tied.page.workspace, task: tied.page.task, revision: tied.page.review.revision });
  assert.deepEqual(peerComparison.current, { workspace: plain.page.workspace, task: plain.page.task, revision: plain.page.review.revision });
  assert.deepEqual(peerComparison.compared, ['clauses', 'fields', 'links']);
  assert.match(next, /两份稿都没有改动/u);
  assert.equal(plain.compare(plain.page).peerComparison.sameTask, true);

  // A page from an earlier version says nothing about relations, and nothing is concluded from that.
  const { links: _links, linkCoverage: _coverage, ...older } = tied.page.review;
  const old = plain.compare({ review: older });
  assert.deepEqual([old.peerComparison.notCompared, old.peerComparison.links], [['links'], undefined]);
  assert.match(old.next, /不能据此认为对方没有/u);

  // The last page alone does not stand for all relations.
  const pages = [tied.f.run(['review', tied.f.task, '--section', '/handoff', '--page-size', '1'])];
  while (pages.at(-1).review.nextCursor) pages.push(tied.f.run(['review', tied.f.task, '--section', '/handoff', '--page-size', '1', '--cursor', pages.at(-1).review.nextCursor]));
  assert.ok(pages.length > 1);
  assert.equal(plain.compare(pages.at(-1)).peerComparison.peerLinksComplete, false);

  // The receiving draft can be named. Another one is refused before anything is compared.
  const { workspace, task } = plain.page;
  assert.equal(plain.compare({ ...tied.page, target: { workspace, task }, targetRevision: plain.page.review.revision }).result, 'ok');
  assert.equal(plain.compare({ ...tied.page, target: { task: tied.page.task } }).result, 'out_of_scope');
  assert.equal(plain.compare({ ...tied.page, target: { root: 'x' } }).result, 'invalid_arguments');
  assert.equal(plain.f.run(['review', plain.f.task, '--section', '/handoff']).review.revision, plain.page.review.revision, 'comparing writes nothing');
});

test('a relation says nothing about an end that may not be read, and a page never outgrows what a reader takes', async () => {
  const f = open({ 'notice.md': '开箱验收使用封签核对。\n' }, '说明开箱验收的规则');
  const { deliveryLinks } = await f.load('app/production/delivery-view');
  const { compareLinks, handoffInput, handoffPage } = await f.load('app/production/handoff-comparison');
  const record = (id, name, links = []) => ({ record: { id, type: 'Scenario', name, links } });
  const link = (id, to) => ({ id, rel: 'uses', to, text: '开箱验收 uses 封签核对', scope: '办理', evidence: [] });
  const pages = [record('a', '开箱验收', [link('l1', 'b'), link('l2', 'c')]), record('b', '封签核对'), record('c', '登记')];
  const contents = { pages, byId: new Map(pages.map(row => [row.record.id, row.record])), blocked: new Set(['b']), withheld: new Set(['a/l2']), evidence: new Map() };
  const [only, ...none] = deliveryLinks(contents);
  assert.deepEqual([only.to, only.fields.text, none], [{ ref: 'b', unavailable: true }, undefined, []]);
  // Whoever cannot read the other end does not bring its conditions either.
  const known = { names: new Set(['开箱验收', '封签核对']), complete: true };
  assert.equal(compareLinks({ links: [only] }, [], known, 'x').records[0].brings, undefined);
  const [uses, mention] = ['uses', 'references'].map(rel => ({ ref: 'a/' + rel, rel, from: { ref: 'a', name: '开箱验收' }, to: { ref: 'b', name: '封签核对' }, fields: {} }));
  assert.equal(compareLinks({ links: [uses, mention] }, [uses], known, 'x').records[0].brings, undefined, 'both drafts bring it');
  const many = Array.from({ length: 4000 }, (_, at) => ({ ...uses, ref: 'a/l' + at, fields: { kind: 'observation', scope: '办理' + at, text: '开箱验收 uses 封签核对' } }));
  const page = handoffPage({ workspace: 'w', task: 't', result: 'ok' }, {}, { revision: 'r', complete: true, members: [] }, 'x', many);
  assert.equal(page.review.linkCoverage, 'limited');
  assert.equal(handoffInput(JSON.stringify(page)).links.length, page.review.links.length);
});
