import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

const kit = mkdtempSync(join(tmpdir(), 'kb312-'));
after(() => rmSync(kit, { recursive: true, force: true, maxRetries: 3 }));
buildWorkspace(kit);
const load = name => import(pathToFileURL(join(kit, 'kit', name + '.mjs')).href);
const { cycles, edgesOf, reach } = await load('knowledge/domain/hierarchy');
const { checkStatements } = await load('knowledge/domain/check');
const { impactOf } = await load('knowledge/domain/impact');
const { endpointOf, memberDigest, memberOf, parseStatement, proposalDigest } = await load('knowledge/domain/statement');

const day = value => value && value + 'T00:00:00Z';
const span = (from, until = null) => ({ from: day(from), until: day(until) });
const isa = (id, child, parent, axis, space, ...time) => ({ id, kind: 'is_a', space, axis, valid: span(...time), subject: { id: child }, target: { id: parent } });

const rows = [
  isa('d1', 'C17', 'C10', 'doc:kind', 'N', '2026-01-01'), isa('d2', 'C17', 'C20', 'doc:kind', 'N', '2026-04-01'),
  isa('d3', 'C10', 'C01', 'doc:kind', 'N', '2026-01-01', '2026-07-01'), isa('d4', 'C20', 'C01', 'doc:kind', 'N', '2026-04-01'),
  isa('d5', 'C10', 'C90', 'doc:legal', 'N', '2026-01-01'), isa('d6', 'C10', 'C91', 'doc:kind', 'S', '2026-01-01'),
  isa('d7', 'C31', 'C10', 'doc:kind', 'N', '2026-04-01'), isa('d8', 'C32', 'C20', 'doc:kind', 'N', '2026-01-01'),
  isa('d9', 'C17', 'C10', 'doc:kind', 'N', '2026-05-01', '2026-06-01'),
];

test('membership holds only where scope, axis and moment agree, and each path stands on its own statements', () => {
  const ask = ({ subject = 'C17', axis = 'doc:kind', space = 'N', asOf = '2026-05-10', up = true, all = true, without = [] } = {}) =>
    reach(edgesOf(rows.filter(row => !without.includes(row.id)), space, axis), subject, up, all, Date.parse(day(asOf)));
  const ids = answer => answer.items.map(row => row.id);
  // Every way up to C01 is one statement into it for each way into the member below.
  const ways = (answer, id) => {
    const at = new Map(answer.items.map(row => [row.id, row]));
    const count = member => member === 'C17' ? 1 : at.get(member).through.reduce((sum, step) => sum + count(step.child), 0);
    return at.has(id) ? count(id) : 0;
  };
  for (const [given, expected, toRoot] of [
    [{ asOf: '2026-03-31' }, ['C01', 'C10'], 1], [{ all: false }, ['C10', 'C20'], 0], [{}, ['C01', 'C10', 'C20'], 3],
    [{ asOf: '2026-07-01' }, ['C01', 'C10', 'C20'], 1], [{ without: ['d1', 'd9'] }, ['C01', 'C20'], 1],
    [{ asOf: '2026-07-01', without: ['d2'] }, ['C10'], 0], [{ without: ['d2', 'd3'] }, ['C10'], 0], [{ axis: 'doc:legal' }, [], 0],
    [{ asOf: '2026-06-01', without: ['d1'] }, ['C01', 'C20'], 1],
  ]) {
    const answer = ask(given);
    assert.deepEqual([ids(answer), ways(answer, 'C01')], [expected, toRoot], JSON.stringify(given));
    for (const row of answer.items) assert.deepEqual([row.path[0].child, row.path.at(-1).parent], ['C17', row.id]);
  }
  assert.deepEqual(ids(ask({ subject: 'C10', space: 'S' })), ['C91']);
  assert.deepEqual(ids(ask({ subject: 'C01', up: false })), ['C10', 'C17', 'C20', 'C31', 'C32']);
  assert.deepEqual(ids(ask({ subject: 'C10', up: false, all: false })), ['C17', 'C31']);
  assert.deepEqual(ask({ all: false }).items[0].through.map(step => step.id), ['d1', 'd9']);
});

test('a loop counts only while all of its statements hold together', () => {
  const ring = arcs => arcs.map(([child, parent, ...time], index) => ({ id: 'a' + index, child, parent, valid: span(...time) }));
  assert.deepEqual(cycles(ring([['U', 'V', '2026-01-01', '2026-06-01'], ['V', 'W', '2026-05-01', '2026-09-01'], ['W', 'U', '2026-07-01', '2026-10-01']])), []);
  assert.deepEqual(cycles(ring([['U', 'V', '2026-01-01', '2026-06-01'], ['V', 'U', '2026-06-01']])), []);
  const [met] = cycles(ring([['U', 'V', '2026-01-01', '2026-06-01'], ['V', 'W', '2026-05-01', '2026-09-01'], ['W', 'U', '2026-05-15', '2026-10-01']]));
  assert.deepEqual([met.from, met.until, met.path.length], [day('2026-05-15'), day('2026-06-01'), 3]);
  const edges = ring([['U', 'V', '2026-01-01'], ['V', 'U', '2026-01-01'], ['A', 'U', '2026-01-01'], ['A', 'B', '2026-01-01']]);
  assert.deepEqual(cycles(edges).map(row => [row.from, row.until]), [[day('2026-01-01'), null]]);
  // What does not touch the loop is still answered, and the loop is named.
  const answer = reach(edges, 'A', true, true, Date.parse(day('2026-02-01')));
  assert.deepEqual([answer.items.map(row => row.id), answer.looped.length], [['B', 'U'], 1]);
});

const page = (id, text, more = {}) => ({ id, type: 'BusinessObject', name: id, evidence: ['E1'], identity: { namespace: 'n', key: id, period: 'p' },
  claims: [{ id: 'meaning', label: '含义', kind: 'definition', text, scope: '全部', evidence: ['E1'] }, { id: 'limit', label: '上限', kind: 'rule', text: '最多 50 条', scope: '提交', evidence: ['E1'] }], ...more });
const pages = new Map([page('C17', '归还垫付费用的申请'), page('C20', '经受理的申请'), page('C28', '入账凭证'), page('R1', '按月归集', { type: 'Rule' }),
  { id: 'E1', type: 'Evidence', name: '制度', evidence: [], source: 's', version: '1', location: 'a.md', digest: 'd' }].map(row => [row.id, row]));
const end = id => endpointOf(pages.get(id), id + '/meaning');
const pin = (id, from = pages) => ({ member: id, digest: memberDigest(memberOf(from.get(id.split('/')[0]), id)) });
const said = (id, kind, more) => ({ format: 'kb.domain-statement/1', id: 'ds.' + id, kind, space: 'N', valid: span('2026-01-01'), basis: [pin('E1')],
  reason: '定义逐项包含', decision: 'approval-1', ...more });
const problems = (statements, library = {}) => {
  const read = statements.map(row => { const { statement, problem } = parseStatement(row); assert.ok(statement, problem); return statement; });
  return checkStatements(read, { pages, ...library }).map(row => [row.id, row.kind]);
};
const old = '1'.repeat(40);

test('a statement is refused when any of its parts cannot be read exactly', () => {
  const good = said('a', 'is_a', { axis: 'k', subject: end('C17'), target: end('C20') });
  assert.ok(parseStatement(good).statement);
  for (const change of [{ space: '' }, { valid: { from: '2026-01-01', until: null } }, { valid: { from: day('2026-01-01') } }, { valid: span('2026-02-01', '2026-01-01') },
    { basis: [] }, { basis: [{ member: 'E1' }] }, { decision: undefined }, { reason: ' ' }, { id: 'ds.a/b' }, { axis: undefined }, { target: end('C17') },
    { state: 'draft' }, { note: 'x' }, { kind: 'same_as' }, { format: 'kb.domain-statement/2' }]) {
    assert.ok(parseStatement({ ...good, ...change }).problem, JSON.stringify(change));
  }
  const evolution = (change, sources, destinations, same = false) => parseStatement(said('e', 'evolution', { change,
    sources: Array.from({ length: sources }, (_, index) => ({ ref: old + '/C0' + index, digest: (same ? 'a' : 'abcdef'[index]).repeat(64) })),
    destinations: destinations.map(ids => ({ when: { always: true }, members: ids.map(id => pin(id)) })) })).statement;
  assert.ok(evolution('retire', 1, []) && evolution('move', 1, [['C17']]) && evolution('merge', 2, [['C17']]) && evolution('split', 1, [['C17'], ['C28']]) && evolution('split', 1, [['C17', 'C28']]));
  assert.ok(!evolution('retire', 1, [['C17']]) && !evolution('move', 1, [['C17'], ['C28']]) && !evolution('merge', 1, [['C17']]) && !evolution('merge', 2, [['C17']], true) && !evolution('split', 1, [['C17']]));
  // The approval covers everything that was said, and nothing about itself.
  assert.equal(proposalDigest(good), proposalDigest({ ...good, decision: 'approval-2' }));
  assert.notEqual(proposalDigest(good), proposalDigest({ ...good, axis: 'other' }));
});

test('statements take effect only with the definitions, evidence and history they were accepted on', () => {
  const kind = (id, from, to, more) => said(id, 'is_a', { axis: 'k', subject: end(from), target: end(to), ...more });
  assert.deepEqual(problems([kind('a', 'C17', 'C20'), said('l', 'label', { subject: end('C17'), label: '报销单' }), said('m', 'label', { subject: end('C28'), label: '报销单' }),
    said('f', 'facet', { axis: 'use', subject: end('C17'), group: end('C28') })]), []);
  assert.deepEqual(problems([kind('a', 'C17', 'R1')]), [['ds.a', 'endpoint']], 'different basic types');
  const renamed = new Map(pages).set('C17', { ...pages.get('C17'), name: '新名称' });
  assert.deepEqual(problems([kind('a', 'C17', 'C20')], { pages: renamed }), [], 'a new name does not reopen the decision');
  const redefined = new Map(pages).set('C20', page('C20', '任何申请'));
  assert.deepEqual(problems([kind('a', 'C17', 'C20')], { pages: redefined }), [['ds.a', 'endpoint']]);
  assert.deepEqual(problems([kind('a', 'C17', 'C20', { state: 'withdrawn' })], { pages: redefined }), []);
  assert.deepEqual(problems([kind('a', 'C17', 'C20', { basis: [{ receipt: 'r', digest: 'a'.repeat(64) }] })]), [['ds.a', 'basis']]);
  assert.deepEqual(problems([kind('a', 'C17', 'C20', { basis: [{ receipt: 'r', digest: 'a'.repeat(64) }] })], { receipt: () => true }), []);
  assert.deepEqual(problems([kind('a', 'C17', 'C20'), kind('b', 'C20', 'C28'), kind('c', 'C28', 'C17')]).map(row => row[1]), ['cycle', 'cycle', 'cycle']);
  assert.deepEqual(problems([kind('a', 'C17', 'C20'), kind('b', 'C20', 'C17', { axis: 'other' })]), []);

  const source = (id, to, ...time) => said(id, 'source', { subject: end(to), external: { namespace: 'erp', key: '7', period: '1' }, valid: span(...time) });
  assert.deepEqual(problems([source('a', 'C17', '2026-01-01', '2026-06-01'), source('b', 'C28', '2026-06-01')]), [], 'a key may be given out again later');
  assert.deepEqual(problems([source('a', 'C17', '2026-01-01', '2026-06-02'), source('b', 'C28', '2026-06-01')]).map(row => row[1]), ['conflict', 'conflict']);

  const before = new Map([page('C09', '综合费用凭单')].map(row => [row.id, row]));
  const history = ref => { const [at, id] = [ref.slice(0, 40), ref.slice(41)]; return at === old && before.has(id) ? memberOf(before.get(id), id) : undefined; };
  const split = (id, more) => said(id, 'evolution', { change: 'split', sources: [{ ref: old + '/C09', digest: pin('C09', before).digest }],
    destinations: [{ when: { purpose: 'submit' }, members: [pin('C17')] }, { when: { purpose: 'voucher' }, members: [pin('C28')] }], ...more });
  assert.deepEqual(problems([split('s')], { history }), []);
  assert.deepEqual(problems([split('s')]), [['ds.s', 'history']]);
  assert.deepEqual(problems([split('s', { sources: [{ ref: old + '/C09', digest: 'a'.repeat(64) }] })], { history }), [['ds.s', 'history']]);
  assert.deepEqual(problems([split('s'), split('t')], { history }).map(row => row[1]), ['conflict', 'conflict']);
  assert.deepEqual(problems([split('s'), split('t', { space: 'S' })], { history }), []);
});

test('taking a judgement in says who joins or leaves which kind and which rules then need a look', () => {
  const things = new Map([page('C17', '申请'), page('C10', '单据'), page('C20', '请求'), page('C01', '文书'),
    { ...page('R10', '单据须编号', { type: 'BusinessRule' }), controls: 'C10' }, { ...page('R01', '文书留存'), type: 'BusinessRule', controls: 'C01' }].map(row => [row.id, row]));
  const [low, high, other, top] = [isa('a', 'C17', 'C10', 'x', 'N', '2026-01-01'), isa('b', 'C10', 'C01', 'x', 'N', '2026-01-01', '2026-07-01'), isa('c', 'C17', 'C20', 'x', 'N', '2026-01-01'), isa('d', 'C20', 'C01', 'x', 'N', '2026-01-01')];
  const join = (row, rest) => impactOf(row, rest, [...rest, row], things);
  assert.deepEqual(join(low, [high]), { gained: ['C17 → C01', 'C17 → C10'], rules: ['R01', 'R10'] });
  // Another way up remains, so taking this one back costs only the nearer kind.
  assert.deepEqual(impactOf({ ...low, state: 'withdrawn' }, [low, high, other, top], [{ ...low, state: 'withdrawn' }, high, other, top], things), { lost: ['C17 → C10'], rules: ['R10'] });
  assert.equal(join({ ...low, space: 'S' }, [{ ...low, id: 'e', space: 'S' }]), undefined, 'the same membership on one more ground changes nothing');
  const moved = { id: 'm', kind: 'evolution', change: 'retire', space: 'N', valid: span('2026-01-01'), sources: [{ ref: '1'.repeat(40) + '/C10' }], destinations: [] };
  assert.deepEqual(join(moved, [low]), { users: ['R10', 'a'], still: ['C10'] });
});
