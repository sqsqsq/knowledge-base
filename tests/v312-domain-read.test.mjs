import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageAccess } from '../scripts/package-access.mjs';
import { library } from './fixtures/v311/author.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb312-read-'));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
const access = join(base, 'access');
mkdirSync(access);
execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', packageAccess(join(base, 'build')), '-C', access]);

const proof = (id, digest) => ({ id, type: 'Evidence', name: '受控来源定位', source: 'source.a', version: 'v1', location: 'a'.repeat(64), digest: digest.repeat(64), scope: '原文仅由获准的工作区按版本回读' });
const thing = (id, name, text, more = {}) => ({ id, type: 'BusinessObject', name, evidence: ['E1'], identity: { namespace: 'N', key: id, period: '1' },
  claims: [{ id: 'meaning', kind: 'definition', text, scope: '单据', evidence: ['E1'] }], ...more });
const records = [proof('E1', 'b'), proof('E2', 'c'),
  thing('C17', '归还申请', '员工先垫付费用后要求公司归还的申请。'), thing('C20', '业务申请', '员工提出、由公司决定是否办理的请求。'), thing('C30', '往来文书', '在公司与员工之间传递的书面请求或答复。'),
  thing('C40', '月末对账', '每月核对垫付与归还的用途。', { aliases: ['对账'] })];

let count = 0;
/** One K with statements made by the package's own functions, sealed and read by a separate package without W or S. */
async function published(make, target = {}, held = records, build = {}) {
  const f = await library(held);
  const { endpointOf, memberDigest, proposalDigest } = await f.load('knowledge/domain/statement');
  const { findMember } = await f.load('knowledge/domain/check');
  const { loadPages } = await f.load('access/pages');
  const seal = (rows, extra = target, { fails, ...options } = build) => {
    const pages = new Map(loadPages({ root: f.knowledge, commit: f.git('rev-parse', 'HEAD').trim() }).map(({ record }) => [record.id, record]));
    const kit = { commit: f.git('rev-parse', 'HEAD').trim(), end: id => endpointOf(pages.get(id), id + '/meaning'), pin: id => ({ member: id, digest: memberDigest(findMember(pages, id)) }) };
    for (const { forged, ...row } of rows(kit)) {
      const said = { format: 'kb.domain-statement/1', space: '公司A', valid: { from: '2026-01-01T00:00:00Z', until: null }, basis: [kit.pin('E1')], reason: '原件逐项写明。', ...row };
      f.put('kb-domain/' + said.id + '.json', JSON.stringify({ decision: 'kb-review#' + proposalDigest(said), ...said, ...forged }, null, 2) + '\n');
    }
    if (f.git('status', '--porcelain')) f.commit();
    const output = join(base, 'formal-' + ++count + '.sqlite');
    const built = spawnSync(process.execPath, [join(f.workspace, 'kit/cli/kb-index.mjs')], { cwd: base, encoding: 'utf8',
      input: JSON.stringify({ root: f.knowledge, ref: 'refs/heads/main', target: 'shared', audience: 'staff', output, ...options }) });
    if (fails) return { output, built };
    assert.equal(built.status, 0, built.stdout + built.stderr);
    const { snapshot, knownAt, domain, domainWithheld } = JSON.parse(built.stdout);
    const bind = (rest = extra, entry = {}) => writeFileSync(join(access, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey: 'a'.repeat(64),
      targets: [{ id: 'shared', audience: 'staff', current: snapshot, snapshots: [{ snapshot, path: output, knownAt, ...(domain && { domain }), ...entry }], ...rest }] }));
    bind();
    const send = request => {
      const { stdout, error } = spawnSync(process.execPath, [join(access, 'kit/cli/kb-access.mjs')], { cwd: access, encoding: 'utf8', input: JSON.stringify({ requestId: 'r', target: 'shared', snapshot, ...request }) });
      assert.ifError(error);
      return JSON.parse(stdout);
    };
    const ask = (op, rest) => send({ domainV: 1, op, space: '公司A', asOf: '2026-08-01T00:00:00Z', ...rest });
    return { f, seal, bind, send, ask, snapshot, domain, domainWithheld, output, commit: kit.commit };
  };
  return seal(make);
}
const kind = (id, child, parent, more) => ({ end }) => ({ id: 'ds.' + id, kind: 'is_a', axis: '单据:办理', subject: end(child), target: end(parent), ...more });
const all = (...makers) => kit => makers.map(make => make(kit));
const label = ({ end }) => ({ id: 'ds.name', kind: 'label', subject: end('C17'), label: '报销单' });
const facet = ({ end }) => ({ id: 'ds.group', kind: 'facet', axis: '用途', subject: end('C17'), group: end('C40') });
const ids = answer => answer.items.map(row => row.id);

test('a reader without the workspace finds an object by a local name, its kinds with their paths, and the reason', async () => {
  const { ask, send, seal, domainWithheld } = await published(all(kind('a', 'C17', 'C20'), kind('b', 'C20', 'C30'), label, facet));
  assert.deepEqual(domainWithheld, []);
  const found = ask('lookup', { name: '报销单' });
  assert.deepEqual([found.status, ids(found), found.items[0].matched[0].by], ['ok', ['C17'], 'label'], JSON.stringify(found));
  assert.deepEqual([ids(ask('lookup', { name: '归还申请' })), ids(ask('lookup', { name: '对账' })), ask('lookup', { name: '没有的词' }).status], [['C17'], ['C40'], 'no_match']);
  const up = ask('parents', { subject: 'C17', axis: '单据:办理', depth: 'all' });
  assert.deepEqual(up.items.map(row => [row.id, row.direct, row.path.length]), [['C20', true, 1], ['C30', false, 2]], JSON.stringify(up));
  assert.deepEqual(ids(ask('members', { parent: 'C30', axis: '单据:办理', depth: 'all' })), ['C17', 'C20']);
  assert.deepEqual(ids(ask('members', { group: 'C40', axis: '用途' })), ['C17']);
  const why = ask('explain', { statement: up.items[0].path[0].statement });
  const read = send({ providerV: 2, op: 'fetch', projection: 'clause', refs: [why.items[0].row.subject.definition] });
  assert.match(JSON.stringify(read.items), /先垫付费用/u, 'every reference goes to the ordinary reader of the same snapshot');
  assert.equal(send({ providerV: 2, op: 'resolve', names: ['报销单'] }).status, 'no_match', 'the ordinary reader keeps its own meaning');
  // Taking one classification back leaves the object and its other judgements.
  const next = seal(all(kit => ({ ...kind('a', 'C17', 'C20')(kit), state: 'withdrawn' })));
  assert.deepEqual([ids(next.ask('parents', { subject: 'C17', axis: '单据:办理', depth: 'all' })), ids(next.ask('lookup', { name: '报销单' }))], [[], ['C17']]);
  assert.match(JSON.stringify(next.send({ providerV: 2, op: 'resolve', names: ['归还申请'] }).items), /C17/u);
});

test('a reader who does not know which scopes or angles exist is shown them with every answer', async () => {
  const elsewhere = ({ end }) => ({ id: 'ds.other', kind: 'label', space: '公司B', subject: end('C20'), label: '报销单' });
  const { ask } = await published(all(kind('a', 'C17', 'C20'), kind('back', 'C20', 'C17', { axis: '单据:归档' }), kind('b', 'C17', 'C30', { space: '公司B' }), label, elsewhere, facet));
  const called = ask('lookup', { name: '报销单', space: undefined });
  assert.deepEqual([called.status, called.items.map(row => [row.id, row.matched[0].space])], ['ok', [['C17', '公司A'], ['C20', '公司B']]], JSON.stringify(called));
  const up = ask('parents', { subject: 'C17', space: undefined });
  // Two angles that point at each other are no loop.
  assert.deepEqual([up.status, up.items.map(row => [row.id, row.through.map(step => [step.space, step.axis])])],
    ['ok', [['C20', [['公司A', '单据:办理']]], ['C30', [['公司B', '单据:办理']]]]], JSON.stringify(up));
  assert.deepEqual(ask('members', { group: 'C40', space: undefined }).items.map(row => [row.id, row.statements[0].axis]), [['C17', '用途']]);
  assert.equal(ask('parents', { subject: 'C17', depth: 'all' }).status, 'invalid_request', 'steps of two angles never add up');
});

test('what a reader may not open leaves no trace, and what was not approved is never answered from', async () => {
  const sealed = await published(all(kind('a', 'C17', 'C20'), kind('b', 'C20', 'C30'), label,
    kit => ({ ...facet(kit), forged: { reason: '后来有人改过。' } }), kind('c', 'C40', 'C30', { valid: { from: '2026-01-01T00:00:00Z', until: '2026-02-01T00:00:00Z' } })));
  assert.deepEqual(sealed.domainWithheld, [{ id: 'ds.group', reasons: ['内容与批准时不同'] }]);
  assert.deepEqual(ids(sealed.ask('members', { group: 'C40', axis: '用途' })), []);
  assert.deepEqual(ids(sealed.ask('parents', { subject: 'C40', axis: '单据:办理' })), [], 'it held only in January');
  assert.equal(sealed.ask('parents', { subject: 'C17', axis: '单据:办理', depth: 'all', asOf: undefined }).status, 'partial');
  sealed.bind({ allowed: ['C17', 'C30', 'E1'] });
  const seen = sealed.ask('parents', { subject: 'C17', axis: '单据:办理', depth: 'all' });
  assert.deepEqual([seen.status, ids(seen), /C20|业务申请/u.test(JSON.stringify(seen))], ['partial', [], false]);
  assert.deepEqual(ids(sealed.ask('lookup', { name: '报销单' })), ['C17']);
  sealed.bind({ withdrawn: ['ds.name'] });
  assert.deepEqual(ids(sealed.ask('lookup', { name: '报销单' })), []);
  for (const [entry, status] of [[{ domain: undefined }, 'unsupported'], [{ domain: { ...sealed.domain, digest: '0'.repeat(64) } }, 'version_mismatch'], [{ domain: { ...sealed.domain, path: 'gone.json' } }, 'unavailable']]) {
    sealed.bind({}, entry);
    assert.equal(sealed.ask('lookup', { name: '报销单' }).status, status);
    assert.equal(sealed.send({ providerV: 2, op: 'resolve', names: ['归还申请'] }).status, 'ok');
  }
  assert.equal(sealed.ask('parents', { subject: 'C17', depth: 'all' }).status, 'invalid_request');
});

test('an earlier reference leads to where its content went, by use, and never picks one when the use is unknown', async () => {
  const moved = ({ commit, pin }) => ({ id: 'ds.parts', kind: 'evolution', change: 'split', sources: [{ ref: commit + '/C40', digest: pin('C40').digest }],
    destinations: [{ when: { purpose: 'submit' }, members: [pin('C17')] }, { when: { purpose: 'voucher' }, members: [pin('C20/meaning'), pin('C30/meaning')] }] });
  const split = (id, source, first, second) => ({ commit, pin }) => ({ id, kind: 'evolution', change: 'split', sources: [{ ref: commit + '/' + source, digest: pin(source).digest }],
    destinations: [{ when: first, members: [pin('C17')] }, { when: second, members: [pin('C40')] }] });
  const limit = op => ({ amount: { op, value: 500, unit: 'CNY' } });
  const more = [split('ds.amount', 'C30', limit('lte'), limit('gt')), split('ds.both', 'C20', { always: true }, { purpose: 'voucher' })];
  let commit;
  const sealed = await published(kit => { commit = kit.commit; return [moved(kit), ...more.map(make => make(kit))]; });
  assert.deepEqual(sealed.domainWithheld, []);
  const states = answer => [answer.status, answer.items.flatMap(row => row.destinations.map(way => [way.state, way.members.map(row => row.id)]))];
  const at = values => sealed.ask('successors', { sourceRef: commit + '/C40', ...(values && { values }) });
  assert.deepEqual(states(at()), ['ok', [['unknown', ['C17']], ['unknown', ['C20/meaning', 'C30/meaning']]]], JSON.stringify(at()));
  assert.deepEqual(at().items[0].destinations[0].missing, ['purpose']);
  assert.deepEqual(states(at({ purpose: 'submit' }))[1].map(row => row[0]), ['yes', 'no']);
  assert.deepEqual(states(at({ purpose: 'inspect' }))[1].map(row => row[0]), ['no', 'no']);
  assert.equal(sealed.ask('successors', { sourceRef: commit + '/C40', asOf: '2025-12-31T00:00:00Z' }).status, 'no_match');
  // The same member read at another revision is only a lead, and so is a bare number.
  const later = sealed.ask('successors', { sourceRef: sealed.f.git('rev-parse', 'HEAD').trim() + '/C40' });
  assert.deepEqual([later.status, later.items.length], ['partial', 1]);
  assert.deepEqual([sealed.ask('successors', { sourceId: 'C40' }).status, sealed.ask('successors', { sourceRef: commit + '/C17' }).status], ['partial', 'no_match']);
  const old = sealed.ask('successors', { sourceRef: commit + '/C40@7' });
  assert.deepEqual([old.status, old.items, old.gaps.length], ['partial', [], 1]);
  // A boundary value, another unit, and two branches that both hold: none of them is settled by taking the first.
  for (const [source, values, expected] of [['C30', { amount: { value: 500, unit: 'CNY' } }, ['yes', 'no']], ['C30', { amount: { value: 501, unit: 'USD' } }, ['unknown', 'unknown']], ['C20', { purpose: 'voucher' }, ['yes', 'yes']]]) {
    const answer = sealed.ask('successors', { sourceRef: commit + '/' + source, values });
    assert.deepEqual(states(answer)[1].map(row => row[0]), expected, JSON.stringify(answer));
  }
  // Half of what has to be read together is not an answer.
  sealed.bind({ allowed: ['C17', 'C20', 'C40', 'E1'] });
  const part = at({ purpose: 'voucher' });
  assert.deepEqual([part.items, /C20|C30/u.test(JSON.stringify(part))], [[], false]);
});

test('the agreed table of kinds is answered the same through a real library, a sealed index and the separate reader', async () => {
  const things = ['C01', 'C10', 'C17', 'C20', 'C31', 'C32', 'C90', 'C91'];
  const at = value => value && value + 'T00:00:00Z';
  const edge = (id, child, parent, axis, space, from, until = null) => ({ end }) => ({ id: 'ds.' + id, kind: 'is_a', axis, space, subject: end(child), target: end(parent), valid: { from: at(from), until: at(until) } });
  const table = [edge('d1', 'C17', 'C10', 'doc:kind', 'N', '2026-01-01'), edge('d2', 'C17', 'C20', 'doc:kind', 'N', '2026-04-01'), edge('d3', 'C10', 'C01', 'doc:kind', 'N', '2026-01-01', '2026-07-01'),
    edge('d4', 'C20', 'C01', 'doc:kind', 'N', '2026-04-01'), edge('d5', 'C10', 'C90', 'doc:legal', 'N', '2026-01-01'), edge('d6', 'C10', 'C91', 'doc:kind', 'S', '2026-01-01'),
    edge('d7', 'C31', 'C10', 'doc:kind', 'N', '2026-04-01'), edge('d8', 'C32', 'C20', 'doc:kind', 'N', '2026-01-01'), edge('d9', 'C17', 'C10', 'doc:kind', 'N', '2026-05-01', '2026-06-01'),
    // One pair changes places at one moment. The other two contradict each other from the start.
    edge('p1', 'C31', 'C32', 'doc:turn', 'N', '2026-01-01', '2026-06-01'), edge('p2', 'C32', 'C31', 'doc:turn', 'N', '2026-06-01'),
    edge('q1', 'C90', 'C91', 'doc:loop', 'N', '2026-01-01'), edge('q2', 'C91', 'C90', 'doc:loop', 'N', '2026-01-01')];
  const without = (...ids) => kit => table.map(make => make(kit)).filter(row => ids.includes(row.id.slice(3))).map(row => ({ ...row, state: 'withdrawn' }));
  const base = await published(all(...table), {}, [proof('E1', 'b'), ...things.map(id => thing(id, '单据' + id, id + ' 是一类单据。'))]);
  assert.deepEqual(base.domainWithheld.map(row => row.id).sort(), ['ds.q1', 'ds.q2']);
  const up = (sealed, given = {}) => ids(sealed.ask('parents', { subject: 'C17', axis: 'doc:kind', space: 'N', asOf: at('2026-05-10'), depth: 'all', ...given }));
  const down = given => ids(base.ask('members', { parent: 'C01', axis: 'doc:kind', space: 'N', asOf: at('2026-05-10'), depth: 'all', ...given }));
  for (const [given, expected] of [[{ asOf: at('2026-03-31') }, ['C01', 'C10']], [{ depth: 'direct' }, ['C10', 'C20']], [{}, ['C01', 'C10', 'C20']], [{ asOf: at('2026-07-01') }, ['C01', 'C10', 'C20']],
    [{ axis: 'doc:legal' }, []], [{ space: 'S', subject: 'C10' }, ['C91']], [{ axis: 'doc:turn', subject: 'C31' }, ['C32']], [{ axis: 'doc:turn', subject: 'C31', asOf: at('2026-06-01') }, []]]) {
    assert.deepEqual(up(base, given), expected, JSON.stringify(given));
  }
  assert.deepEqual(down(), ['C10', 'C17', 'C20', 'C31', 'C32']);
  assert.deepEqual(down({ parent: 'C10', depth: 'direct' }), ['C17', 'C31']);
  const turned = [];
  for (let cursor, first = true; first || cursor; first = false) {
    const page = base.ask('members', { parent: 'C01', axis: 'doc:kind', space: 'N', asOf: at('2026-05-10'), depth: 'all', pageSize: 2, ...(cursor && { cursor }) });
    turned.push(...ids(page));
    cursor = page.nextCursor;
  }
  assert.deepEqual(turned, down());
  base.bind({ withdrawn: ['ds.d2', 'ds.d3'] });
  assert.deepEqual(up(base), ['C10']);
  const first = base.seal(without('d1', 'd9'));
  assert.deepEqual(up(first), ['C01', 'C20']);
});

test('an entry found by a business name starts an ordinary preparation only while its question still gives it', async () => {
  const sealed = await published(all(kind('a', 'C17', 'C20'), label, ({ commit, pin }) => ({ id: 'ds.moved', kind: 'evolution', change: 'split', sources: [{ ref: commit + '/C40', digest: pin('C40').digest }],
    destinations: [{ when: { purpose: 'voucher' }, members: [pin('C20'), pin('C30')] }, { when: { purpose: 'submit' }, members: [pin('C17')] }] })));
  const { send, bind } = sealed, space = '公司A', asOf = '2026-08-01T00:00:00Z';
  const prepare = (domainStarts, more = {}) => send({ v: 'kb.consume/2', op: 'prepare', goal: '毫不相干的问句 zzz', purpose: 'explain', changes: [], scope: [], ...(domainStarts && { domainStarts }), ...more });
  const starts = answer => answer.findings.find(row => row.starts)?.starts.map(row => row.id).sort();
  const via = { op: 'lookup', name: '报销单', space, asOf };
  const [{ ref }] = sealed.ask('lookup', { name: '报销单' }).items;
  assert.deepEqual(starts(prepare()), []);
  const held = prepare([{ ref, via }]);
  assert.deepEqual([held.domain.starts[0].state, starts(held), held.domain.starts[0].members], ['held', ['C17'], [ref]], JSON.stringify(held));
  assert.match(JSON.stringify(held.findings), /先垫付费用/u);
  // A question that has no answer yet is worth keeping as well.
  const none = prepare([{ via: { op: 'members', parent: 'C40', axis: '单据:办理', depth: 'all', space, asOf } }]);
  assert.deepEqual([none.domain.starts[0].status, none.domain.starts[0].members], ['no_match', []]);
  assert.notEqual(none.progress.input, prepare().progress.input);
  // What a client says it found is not taken over: another object, an older version, more than the question allows.
  const other = ref.replace('C17', 'C40');
  assert.deepEqual([prepare([{ ref: other, via }]), prepare([{ ref: '1'.repeat(40) + '/C17', via }])].map(row => [row.domain.starts[0].state, starts(row), row.status]), [['gone', [], 'partial'], ['changed', [], 'partial']]);
  for (const bad of [[], [{ ref }], [{ ref, via: { ...via, snapshot: 'x' } }], [{ ref, via: { op: 'explain', statement: 'ds.a' } }], [{ ref, via: { op: 'lookup', space } }]]) {
    assert.equal(prepare(bad).status, 'invalid_request', JSON.stringify(bad));
  }
  assert.equal(send({ v: 'kb.consume/2', op: 'verify', stage: 'input', goal: 'g', changes: [], scope: [], actual: { revision: '1', purpose: 'explain', content: 'x' }, domainStarts: [{ via }] }).status, 'invalid_request');
  // Where an old member went depends on the case. Undecided gives no start, decided gives all that has to be read together.
  const went = { op: 'successors', sourceRef: sealed.commit + '/C40', space, asOf }, to = ref.replace('C17', 'C20');
  const open = prepare([{ ref: to, via: went }]), known = prepare([{ ref: to, via: { ...went, values: { purpose: 'voucher' } } }]);
  assert.deepEqual([open.domain.starts[0].state, starts(open), known.domain.starts[0].state, starts(known)], ['open', [], 'held', ['C20', 'C30']]);
  // The number alone, or a reference to another revision, has to be compared with the original first.
  const values = { purpose: 'voucher' }, loose = prepare([{ ref: to, via: { op: 'successors', sourceId: 'C40', space, asOf, values } }]);
  assert.deepEqual([loose.domain.starts[0].state, starts(loose), loose.status], ['open', [], 'partial']);
  // An entry that holds only at some time is said to, where the answer is judged as a whole.
  const { asOf: _, ...undated } = via, timeless = prepare([{ ref, via: undated }]);
  assert.deepEqual([timeless.domain.starts[0].state, timeless.status, timeless.gaps.some(gap => gap.includes('asOf')), timeless.grounding.complete], ['held', 'partial', true, false]);
  // Taking the name back closes the entry. The object itself is still read by its reference.
  bind({ withdrawn: ['ds.name'] });
  const gone = prepare([{ ref, via }]);
  assert.deepEqual([gone.domain.starts[0].state, starts(gone)], ['gone', []]);
  const named = { changes: [{ kind: '调整', item: ref, from: '甲', to: '乙' }] };
  assert.deepEqual(starts(prepare(undefined, named)), ['C17']);
  bind(undefined, { domain: undefined });
  const without = prepare([{ ref, via }], named);
  assert.deepEqual([without.domain.starts[0].status, starts(without)], ['unsupported', ['C17']], 'what does not rest on the entry is still answered');
});

test('a reader with limits learns the same about what is hidden and what never was', async () => {
  const external = key => ({ namespace: 'ERP', key, period: '2026' });
  const source = ({ end }) => ({ id: 'ds.src', kind: 'source', subject: end('C20'), external: external('T9') });
  const moved = ({ commit, pin }) => ({ id: 'ds.moved', kind: 'evolution', change: 'replace', sources: [{ ref: commit + '/C40', digest: pin('C40').digest }], destinations: [{ when: { always: true }, members: [pin('C20')] }] });
  const s = await published(all(kind('a', 'C17', 'C20'), source, moved, kit => ({ ...facet(kit), subject: kit.end('C20') })));
  s.bind({ allowed: ['C17', 'C30', 'C40', 'E1'] });
  const told = ({ status, items, coverage, gaps }) => ({ status, items, coverage, gaps });
  const start = key => { const { starts: [{ via: _, ...row }] } = s.send({ v: 'kb.consume/2', op: 'prepare', goal: '归还申请', purpose: 'explain', changes: [], scope: [], domainStarts: [{ via: { op: 'lookup', external: external(key) } }] }).domain; return row; };
  for (const [op, hidden, never] of [['lookup', { external: external('T9') }, { external: external('T8') }], ['lookup', { name: '业务申请' }, { name: '没有这个' }], ['parents', { subject: 'C17' }, { subject: 'C30' }],
    ['members', { group: 'C40' }, { group: 'C30' }], ['successors', { sourceId: 'C40' }, { sourceId: 'C30' }], ['explain', { statement: 'ds.a' }, { statement: 'ds.b' }]]) {
    assert.deepEqual(told(s.ask(op, hidden)), told(s.ask(op, never)), op + JSON.stringify(hidden));
  }
  assert.deepEqual(start('T9'), start('T8'));
  // A snapshot that cannot be read has no answer. It does not say that there is nothing.
  s.bind({}, { path: 'missing.sqlite' });
  assert.deepEqual(['T9', 'T8'].map(key => s.ask('lookup', { external: external(key) }).status), ['unavailable', 'unavailable']);
});

test('where something went is told to those who had access to what it came from, whatever part of the record that was', async () => {
  const held = [...records.slice(0, 5), thing('C40', '月末对账', '每月核对垫付与归还的用途。', { key: { field: '单号', from: 'x', retry: 'y' }, scenarios: [{ id: 'S-monthly', name: '每月核对', uses: 'C40', evidence: ['E1'] }],
    claims: [{ id: 'meaning', kind: 'definition', text: '每月核对垫付与归还的用途。', scope: '单据', evidence: ['E1'] }, { id: 'limit', kind: 'requirement', text: '上限九十万。', scope: '单据', evidence: ['E1'] }] })];
  const parts = ['C40/limit', 'C40.key', 'S-monthly'];
  const from = ({ commit, pin }) => parts.map((member, index) => ({ id: 'ds.m' + index, kind: 'evolution', change: 'replace', sources: [{ ref: commit + '/' + member, digest: pin(member).digest }], destinations: [{ when: { always: true }, members: [pin('C17')] }] }));
  const s = await published(from, {}, held);
  const found = sealed => parts.map(member => sealed.ask('successors', { sourceRef: s.commit + '/' + member }).items.length);
  assert.deepEqual(found(s), [1, 1, 1]);
  s.bind({ allowed: ['C17', 'C40', 'E1'] });
  assert.deepEqual(found(s), [1, 1, 1]);
  s.bind({ withdrawn: ['C40/limit'] });
  assert.deepEqual(found(s), [0, 1, 1]);
  s.bind({ withdrawn: ['C40'] });
  assert.deepEqual(found(s), [0, 0, 0]);
  assert.deepEqual(found(s.seal(() => [], {}, { allowed: ['C17', 'C40', 'E1'] })), [1, 1, 1], 'an audience copy keeps the same');
  // The usual case: the record is gone. Its old name can still be given to an audience, and leaving it out is reported to the builder alone.
  s.f.git('rm', '-q', 'kb/C40.md');
  const gone = s.seal(() => [], {}, { allowed: ['C17', 'C40', 'E1'] });
  assert.deepEqual([found(gone), gone.domainWithheld], [[1, 1, 1], []]);
  const without = s.seal(() => [], {}, { allowed: ['C17', 'E1'] });
  assert.deepEqual([found(without), without.domainWithheld.map(row => row.id)], [[0, 0, 0], ['ds.m0', 'ds.m1', 'ds.m2']]);
  assert.equal(s.seal(() => [], {}, { allowed: ['C17', 'C41', 'E1'], fails: true }).built.status !== 0, true, 'a name nothing explains is a mistake in the list');
});

test('direct facts of different times, wording and types of values', async () => {
  const turn = [['a', 'C17', 'C20', null, '2026-06-01T00:00:00Z'], ['b', 'C20', 'C17', '2026-06-01T00:00:00Z', null]].map(([id, child, parent, start, until]) => kind(id, child, parent, { valid: { from: start, until } }));
  const levels = ({ commit, pin }) => ({ id: 'ds.level', kind: 'evolution', change: 'split', sources: [{ ref: commit + '/C40', digest: pin('C40').digest }], destinations: [{ when: { level: 3 }, members: [pin('C20')] }, { when: { not: { level: 3 } }, members: [pin('C30')] }] });
  const s = await published(all(...turn, levels, kit => ({ ...label(kit), label: 'ERP Claim' })));
  const { asOf: _, ...undated } = { asOf: 1, subject: 'C17', axis: '单据:办理' };
  const near = s.send({ domainV: 1, op: 'parents', space: '公司A', ...undated });
  assert.deepEqual([ids(near), near.items[0].through[0].valid.until, near.gaps.length], [['C20'], '2026-06-01T00:00:00Z', 1], JSON.stringify(near));
  for (const name of ['ERP Claim', 'erp claim', ' ＥＲＰ Claim ']) assert.deepEqual(ids(s.ask('lookup', { name })), ['C17'], name);
  const states = level => s.ask('successors', { sourceRef: s.commit + '/C40', values: { level } }).items[0].destinations.map(row => row.state);
  assert.deepEqual([3, 4, '3'].map(states), [['yes', 'no'], ['no', 'yes'], ['unknown', 'unknown']]);
  // A rebuild beside what an earlier one left does not stop half way.
  rmSync(s.output);
  const again = s.seal(() => [], {}, { output: s.output, fails: true });
  assert.match(again.built.stdout + again.built.stderr, /domain file of an earlier build/u);
});

test('an entry that closed holds back nothing else that changed for the same task', async () => {
  const rule = (id, controls, text) => ({ id, type: 'BusinessRule', name: '受理要求' + id, controls, event: '提交', stage: '受理', stateless: '每次都核实', evidence: ['E1'],
    claims: [{ id: 'r', kind: 'implementation', text, scope: '单据', evidence: ['E1'] }] });
  const s = await published(all(label), {}, [...records, rule('R1', 'C20', '提交后五日内决定。'), rule('R2', 'C17', '提交时附票据。')]);
  const { assemble, installationDomain, installationV2 } = await import(pathToFileURL(join(access, 'kit/api/access.mjs')));
  const state = {}, send = () => { throw new Error('unused'); };
  send.binding = (_, task) => ({ task, canAsk: true, ...state });
  const [{ ref }] = s.ask('lookup', { name: '报销单' }).items;
  const run = assemble(send, installationV2(access), installationDomain(access));
  const prepare = (snapshot, at = ref) => run({ v: 'kb.consume/2', op: 'prepare', requestId: 'p', target: 'shared', snapshot, task: 'T1', goal: '毫不相干的问句 zzz', scope: [],
    changes: [{ kind: '调整', item: 'C20', from: '甲', to: '乙' }], domainStarts: [{ ref: at, via: { op: 'lookup', name: '报销单' } }] });
  state.checkpoint = prepare(s.snapshot).investigation.checkpoint;
  s.f.save(rule('R1', 'C20', '提交后三日内决定。'));
  const next = s.seal(kit => [{ ...label(kit), state: 'withdrawn' }]);
  const later = prepare(next.snapshot);
  assert.equal(later.domain.starts[0].state, 'gone');
  assert.ok(later.investigation.reopened.some(row => row.id === 'R1/r'), JSON.stringify(later.investigation));
  // What the closed entry used to bring was not read, which is neither removed nor unchanged. Once it is read again, its change is told.
  assert.deepEqual(later.investigation.removed, []);
  state.checkpoint = later.investigation.checkpoint;
  s.f.save(rule('R2', 'C17', '提交时附票据和合同。'));
  const open = s.seal(kit => [label(kit)]);
  const back = prepare(open.snapshot, open.ask('lookup', { name: '报销单' }).items[0].ref);
  assert.equal(back.domain.starts[0].state, 'held');
  assert.ok(back.investigation.reopened.some(row => row.id === 'R2/r'), JSON.stringify(back.investigation));
});
