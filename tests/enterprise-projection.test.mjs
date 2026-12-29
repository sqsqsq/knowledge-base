import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';
import { enterpriseProjectionFixture, ids } from './fixtures/v314/enterprise-projection.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-exact-'));
after(() => rmSync(root, { recursive: true, force: true }));
buildWorkspace(root);
const load = name => import(pathToFileURL(join(root, 'kit', name + '.mjs')).href);
const { projectAudience, projectPublished, bindPublished } = await load('api/workspace');
const { enterpriseReading, openProjectionFiles, ProjectionReadFailure, projectionSelects } = await load('api/access');
const { checkProjection } = await load('publication/projection-readback');
const { projectionFileQuery } = await load('shared/projection-query');
const { projectionFile, eventKey } = await load('shared/projection-events');
const { m1, m2, noUse, controls, unorderedProofs, mixedProofs, conditions, point, k1, k2 } = enterpriseProjectionFixture(projectAudience);

const queryFor = file => projectionFileQuery(file);
const { target, audience } = m1.view;
const readback = (file, query = queryFor(file), baseline) => checkProjection({
  expected: ({ snapshot }) => snapshot === file.view.snapshot ? file : baseline?.view.snapshot === snapshot ? baseline : undefined,
  query,
}, {
  target, audience, candidate: 'candidate', baseline: baseline?.view.snapshot ?? null, group: 'clearance', revision: k2,
  members: [], removed: [], projectionSnapshot: file.view.snapshot,
}, { withdrawn: [] });
const mapEvents = (query, change) => request => {
  const slice = query(request);
  return { ...slice, events: slice.events.flatMap(event => change(event, request.select)) };
};
function reader(file, query = queryFor(file), overrides = {}) {
  const view = { ...file.view, exact: 'verified', search: 'pending', commitment: 'independent' };
  const send = enterpriseReading({ bind: () => ({
    target, audience, tenant: 'synthetic', reader: 'reader', current: view.snapshot, views: [view], ...overrides,
  }), query, cursorKey: Buffer.alloc(32) });
  return (op, args) => send({ providerV: 2, requestId: 'read-' + op, target, op,
    ...(op === 'open' ? { requestedSnapshot: view.snapshot } : { snapshot: view.snapshot }), ...args });
}
const inbound = { roots: [ids.fieldPage], direction: 'in', relation: 'depends_on' };
const edgeFault = (event, select) => event.kind === 'edge' && select.relation === 'depends_on' && event.value.owner === ids.rule
  ? { ...event, value: { ...event.value, owner: ids.rule + '@3' } } : event;

test('projection and runtime distinguish same-count owner drift from a normal relation', () => {
  const safe = queryFor(m1);
  const broken = mapEvents(safe, edgeFault);
  assert.ok(readback(m1));
  assert.equal(readback(m1, broken), undefined);
  const original = reader(m1)('neighbors', inbound);
  assert.equal(original.status, 'ok');
  assert.equal(original.items.length, 2);
  assert.ok(original.items.every(edge => edge.ref.startsWith(k2) && edge.ref.endsWith('@3')));
  assert.equal(reader(m1, broken)('neighbors', inbound).status, 'version_mismatch');
  const scoped = reader(m1, broken, { allowed: [ids.fieldPage] })('neighbors', inbound);
  assert.ok(['partial', 'no_match'].includes(scoped.status));
  assert.deepEqual(scoped.items, []);
  const misplaced = projectionFile(m1.view, m1.events.map(event => event.kind === 'edge' && event.value.edge.relation === 'depends_on'
    ? { ...event, value: { ...event.value, finishOwner: ids.gap } } : event));
  const wrongRoot = { ...inbound, roots: [ids.gap] };
  assert.equal(reader(m1)('neighbors', wrongRoot).status, 'no_match');
  assert.equal(reader(m1, queryFor(misplaced))('neighbors', wrongRoot).status, 'version_mismatch');
});

test('a calculation row cannot contradict the member clause or silently change its selection key', () => {
  const fetch = { refs: [ids.rule], projection: 'clause' };
  const fetchGood = reader(m1)('fetch', fetch);
  assert.equal(fetchGood.status, 'ok');
  assert.equal(fetchGood.items[0].rule.effect.returns, 'hold');
  const withEffect = item => ({ ...item, effect: { returns: 'reject' } });
  for (const change of [
    data => ({ ...data, rule: withEffect(data.rule) }),
    data => ({ ...data, clause: withEffect(data.clause) }),
    data => ({ ...data, rule: withEffect(data.rule), clause: withEffect(data.clause) }),
    data => ({ ...data, rule: { ...data.rule, when: { always: false } } }),
    data => ({ ...data, rule: { ...data.rule, evidence: [] } }),
  ]) {
    const fault = mapEvents(queryFor(m1), event => event.kind === 'rule' && event.value.id === ids.rule
      ? { ...event, value: { ...event.value, data: change(event.value.data) } } : event);
    assert.equal(readback(m1, fault), undefined);
    assert.equal(reader(m1, fault)('fetch', fetch).status, 'version_mismatch');
  }
  const fault = mapEvents(queryFor(m1), event => event.kind === 'rule' && event.value.id === ids.rule
    ? { ...event, value: { ...event.value, controls: 'cap.other' } } : event);
  assert.equal(readback(m1, fault), undefined);
  assert.equal(reader(m1, fault)('fetch', fetch).status, 'version_mismatch');
});

test('explanation and unresolved controls retain distinct point semantics', () => {
  const select = { kind: 'rule', ids: [], point };
  const get = (file, select) => queryFor(file)({ ...file.view, access: { withdrawn: [] }, select }).events;
  const byPoint = get(controls, select);
  assert.ok(byPoint.some(event => event.value.id === ids.blank && event.value.controls === ''));
  assert.ok(!byPoint.some(event => event.value.id === ids.description));
  const descriptions = get(controls, { kind: 'rule', ids: [ids.description] });
  assert.equal(descriptions.length, 1);
  assert.equal(descriptions[0].value.controls, undefined);
  const coerced = projectionFile(controls.view, controls.events.map(event =>
    event.kind === 'rule' && event.value.id === ids.description ? { ...event, value: { ...event.value, controls: '' } } : event));
  assert.ok(get(coerced, select).some(event => event.value.id === ids.description));
  assert.equal(readback(controls, queryFor(coerced)), undefined);
  assert.equal(reader(controls, queryFor(coerced))('rulesFor', point).status, 'version_mismatch');
  assert.equal(get(controls, { kind: 'rule', ids: [] }).length, 0);
});

function withReceipt(expected, actual, observedDigest = readback(expected)) {
  const manifest = { target, audience, snapshot: expected.view.snapshot, pages: [], paths: [] };
  const state = {
    active: manifest, versions: [manifest], withdrawn: [], candidates: [],
    activatedReadbacks: [{ snapshot: manifest.snapshot, observation: {
      projectionSnapshot: manifest.snapshot, projectionDigest: observedDigest, exact: 'visible', search: 'not_required',
    } }],
  };
  const managed = { id: target, audience, readback: { commitment: 'independent',
    projection: { expected: () => expected, query: queryFor(actual) } } };
  const publication = { target: () => managed, ledger: { read: () => state } };
  return bindPublished(publication, target, { tenant: 'synthetic', reader: 'reader' }, () => actual.view);
}

test('binding honors a verified receipt and rejects a same-key replacement of the view or data', () => {
  const original = withReceipt(m1, m1);
  assert.equal(original.views.length, 1);
  const head = key => projectionFile({ ...m1.view, ...key }, m1.events);
  for (const actual of [head({ policy: 'operator-2' }), head({ revisions: [k1] })]) {
    assert.equal(withReceipt(m1, actual).views.length, 0);
    assert.equal(withReceipt(actual, actual, m1.digest).views.length, 0);
    assert.equal(withReceipt({ ...actual, digest: m1.digest }, actual, m1.digest).views.length, 0);
  }
  const modified = projectionFile(m1.view, m1.events.map(event => edgeFault(event, { relation: 'depends_on' })));
  const path = join(root, 'same-name-replaced.json');
  writeFileSync(path, JSON.stringify(modified));
  const read = reader(m1, openProjectionFiles([path]), { views: original.views });
  assert.equal(read('open', { purpose: 'read verified version' }).status, 'version_mismatch');
});

test('a missing edge in the source differs from a silent omission after projection', () => {
  const uses = { roots: [ids.scope], direction: 'in', relation: 'uses' };
  const count = file => reader(file)('neighbors', uses).items.length;
  assert.deepEqual([count(m1), count(m2), count(noUse)], [3, 2, 1]);
  assert.ok(readback(m2, undefined, m1));
  assert.ok(readback(noUse, undefined, m1));
  const drops = mapEvents(queryFor(m2), event => event.kind === 'edge' && event.value.edge.relation === 'uses' &&
    event.value.edge.from === ids.evening ? [] : event);
  assert.equal(readback(m2, drops, m1), undefined);
  const superseded = k1 + '/' + ids.evening;
  const ghost = m1.events.find(event => event.kind === 'member' && event.value.member.ref === superseded);
  const addsOldRef = request => {
    const slice = queryFor(m2)(request);
    return request.select.kind === 'member' && request.select.refs.includes(superseded)
      ? { ...slice, events: [...slice.events, ghost] } : slice;
  };
  assert.equal(readback(m2, addsOldRef, m1), undefined);
  const query = queryFor(m2);
  const usesCurrentRef = request => request.select.kind === 'member' && request.select.refs.includes(superseded)
    ? query({ ...request, select: { kind: 'member', refs: request.select.refs.map(ref => ref === superseded ? ids.evening : ref) } })
    : query(request);
  assert.equal(readback(m2, usesCurrentRef, m1), undefined);
  assert.equal(reader(m2)('neighbors', { ...uses, roots: [ids.gap] }).status, 'partial');
});

test('T06: both mixed views answer each of seven selections and preserve independent roots', () => {
  for (const [file, revision, edgeTotal] of [[m1, k1, 3], [m2, k2, 2]]) {
    const access = { withdrawn: [] };
    const ask = select => ({ ...file.view, access, select });
    const simple = queryFor(file);
    const indexed = projectionFileQuery(file, true);
    const equal = select => {
      const observed = simple(ask(select));
      assert.deepEqual(observed.view, file.view);
      assert.equal(observed.complete, true);
      assert.ok(observed.events.every(row => projectionSelects(select, row)));
      const byKey = events => [...events].sort((a, b) => eventKey(a).localeCompare(eventKey(b)));
      assert.deepEqual(byKey(indexed(ask(select)).events), byKey(observed.events));
      return observed.events;
    };
    const ref = revision + '/' + ids.evening;
    const edges = { kind: 'edge', direction: 'in', relation: 'uses', roots: [ids.scope] };
    const outgoing = { kind: 'edge', direction: 'out', relation: 'uses' };
    const members = { kind: 'member', refs: [ref, k2 + '/' + ids.rule + '@3'], names: ['certificate registry'] };
    const search = { kind: 'search', terms: ['inspection certificate', 'walkup counter'], types: ['Capability', 'Scenario'] };
    assert.deepEqual(equal({ kind: 'inspect' }), []);
    assert.deepEqual(equal(members).map(event => event.value.member.id), [ids.evening, ids.rule, ids.scope]);
    assert.equal(equal(edges).length, edgeTotal);
    assert.deepEqual(equal({ kind: 'rule', ids: [], point }).map(event => event.value.id), [ids.fallback, ids.rule]);
    const orders = equal({ kind: 'priority', rules: [ids.rule, ids.fallback] });
    assert.equal(orders.length, 2);
    assert.equal(orders[0].value.id, orders[1].value.id);
    assert.ok(orders.every(row => row.value.verified && row.value.over === ids.rule));
    const uses = equal({ kind: 'evidenceUse', proofs: [ids.proof] }).map(row => row.member);
    assert.ok(uses.includes(ids.rule) && uses.includes(ids.fallback));
    assert.deepEqual(equal(search).map(event => event.value.member.id), [ids.scope, ids.walkup]);

    const combined = equal({ ...outgoing, roots: [ids.walkup, ids.evening] });
    assert.equal(combined.length, edgeTotal);
    const roots = [ids.walkup, ids.evening];
    assert.deepEqual(new Set(combined.map(eventKey)),
      new Set(roots.flatMap(root => equal({ ...outgoing, roots: [root] }).map(eventKey))));
    assert.deepEqual(equal({ ...edges, roots: [ids.gap] }).map(row => row.kind), ['gap']);
    assert.equal(equal({ kind: 'edge', ...inbound }).length, 2);
    assert.deepEqual(equal({ ...edges, roots: [ids.scope.slice(0, -1)] }), []);
    assert.deepEqual(equal({ kind: 'member', refs: [k2 + '/' + ids.rule + '@9'] }), []);
    assert.deepEqual(equal({ kind: 'rule', ids: [] }), []);
    assert.deepEqual(equal({ kind: 'evidenceUse', proofs: [] }), []);
    assert.deepEqual(equal({ kind: 'priority', rules: [] }), []);
    assert.deepEqual(equal({ ...search, terms: [] }), []);
  }
});

test('T11: distinguish deny, bad version, unavailable, truncated, and a complete empty answer', () => {
  const safe = queryFor(m1);
  const search = query => query('search', { question: 'certificate' });
  for (const [fault, status] of [
    ['denied', 'denied'], ['version_mismatch', 'version_mismatch'], ['unavailable', 'unavailable'],
    ['inconsistent', 'version_mismatch'],
  ]) {
    const call = reader(m1, request => {
      if (request.select.kind === 'search') throw new ProjectionReadFailure(fault, 'Diagnostic only');
      return safe(request);
    });
    const answer = search(call);
    assert.equal(answer.status, status);
    assert.ok(!JSON.stringify(answer).includes('Diagnostic only'));
  }
  const transform = revise => reader(m1, request => {
    const slice = safe(request);
    return request.select.kind === 'search' ? revise(slice) : slice;
  });
  assert.equal(search(transform(() => undefined)).candidateState, 'limited');
  const cut = search(transform(slice => ({ ...slice, complete: false })));
  assert.equal(cut.status, 'partial');
  assert.equal(cut.coverage.state, 'limited');
  assert.equal(cut.items[0].id, ids.scope);
  assert.equal(search(transform(slice => ({ ...slice, events: [] }))).candidateState, 'empty');
  assert.equal(reader(m1)('neighbors', { roots: [ids.gap], relation: 'uses', direction: 'out' }).status, 'no_match');
  const invalid = search(transform(slice => ({ ...slice, complete: undefined })));
  assert.equal(invalid.status, 'unavailable');
  const missingView = transform(slice => ({ ...slice, view: { target, audience } }));
  assert.equal(search(missingView).status, 'version_mismatch');
  assert.equal(search(transform(slice => ({ ...slice, events: [slice.events[0], slice.events[0]] }))).status, 'version_mismatch');
  const withheld = search(reader(m1, safe, { allowed: [] }));
  assert.equal(withheld.candidateState, 'limited');
  assert.deepEqual(withheld.items, []);
  assert.equal(search(reader(m1)).candidateState, 'hits');
});

test('T31: a sealed mixed view binds exact stable IDs and complete 40- or 64-digit refs', () => {
  const exactRef = k2 + '/' + ids.rule + '@3';
  const resolve = (file, refs) => reader(file)('resolve', { refs });
  assert.deepEqual(resolve(m1, [ids.rule, exactRef]).items.map(row => row.ref), [exactRef, exactRef]);
  assert.equal(resolve(m1, [k1 + '/' + ids.evening]).items[0].revision, k1);
  assert.equal(resolve(m2, [k2 + '/' + ids.evening]).items[0].revision, k2);
  for (const ref of [k1 + '/' + ids.rule + '@3', k2 + '/' + ids.rule + '@2', k2 + '/' + ids.rule]) {
    assert.equal(resolve(m1, [ref]).status, 'version_mismatch');
  }
  const safe = queryFor(m1);
  const broad = request => request.select.kind === 'member' && request.select.refs.includes(k2 + '/' + ids.rule + '@2')
    ? safe({ ...request, select: { kind: 'member', refs: [ids.rule] } }) : safe(request);
  assert.equal(reader(m1, broad)('resolve', { refs: [k2 + '/' + ids.rule + '@2'] }).status, 'version_mismatch');
});

test('formal projection refuses a selected member with the wrong sealed path or blob', () => {
  const member = m1.events.find(event => event.kind === 'member' && event.value.member.id === ids.gap).value;
  const { record } = member.payload;
  const origin = member.origin;
  const { target, audience, snapshot, format: _format, revisions: _revisions, restricted: _restricted, ...configuration } = m1.view;
  const manifest = { target, audience, snapshot, paths: [], pages: [{
    object: ids.gap, version: origin.revision, semantic: 'approved', input: { path: origin.path, blob: origin.blob },
  }] };
  const project = origin => projectPublished(manifest, configuration, () => ({ record, origin, visible: true, content: '', body: '' }));
  assert.equal(project(origin).events[0].value.member.id, ids.gap);
  assert.throws(() => project({ ...origin, path: 'kb/same-id-different-page.md' }));
  assert.throws(() => project({ ...origin, blob: '9'.repeat(40) }));
});

test('T27: KB pagination does not make a truncated same-name selection complete', () => {
  const rows = Array.from({ length: 1001 }, (_, index) => {
    const id = 'object.lock-' + String(index).padStart(4, '0');
    return { origin: { namespace: 'equipment', revision: k1, path: id + '.md', blob: k1 },
      record: { id, type: 'Object', name: 'Spare locker', evidence: [] }, content: '', body: '', visible: true };
  });
  const { format: _format, revisions: _revisions, ...configuration } = m1.view;
  const file = projectAudience({ ...configuration, snapshot: 'spare-lockers' }, rows);
  const query = queryFor(file);
  const call = reader(file, request => {
    const slice = query(request);
    return slice.events.length > 1000 ? { ...slice, events: slice.events.slice(0, 1000), complete: false } : slice;
  });
  const seen = new Set();
  let cursor;
  for (let page = 1; page <= 10; page++) {
    const reply = call('resolve', { names: ['Spare locker'], pageSize: 100, ...(cursor ? { cursor } : {}) });
    assert.equal(reply.status, 'partial');
    assert.equal(reply.coverage.state, page < 10 ? 'more' : 'limited');
    assert.equal(reply.items.length, 100);
    for (const row of reply.items) seen.add(row.id);
    cursor = reply.nextCursor;
  }
  assert.equal(cursor, undefined);
  assert.equal(seen.size, 1000);
  const result = call('resolve', { refs: [rows[1000].record.id] });
  assert.equal(result.status, 'ok');
  assert.equal(result.items[0].id, rows[1000].record.id);
});

test('a rule keeps all exact evidence across input order, duplicates, and mixed revisions', () => {
  const request = { refs: [ids.rule], projection: 'clause' };
  for (const [file, refs] of [
    [unorderedProofs, [k1 + '/proof.annex', k1 + '/' + ids.proof]],
    [mixedProofs, [k1 + '/' + ids.proof, k2 + '/proof.annex']],
  ]) {
    assert.ok(readback(file));
    const read = reader(file);
    const exact = read('fetch', request);
    assert.equal(exact.status, 'ok');
    assert.deepEqual(exact.items[0].rule.evidence, refs);
    const rules = read('rulesFor', point);
    assert.equal(rules.status, 'ok');
    assert.deepEqual(rules.items.find(row => row.member.id === ids.rule).rule.evidence, refs);
    for (const evidence of [refs.slice(1), [refs[0], k2 + '/proof.other']]) {
      const fault = mapEvents(queryFor(file), event => event.kind === 'rule' && event.value.id === ids.rule
        ? { ...event, value: { ...event.value, data: { ...event.value.data,
          rule: { ...event.value.data.rule, evidence } } } } : event);
      assert.equal(reader(file, fault)('fetch', request).status, 'version_mismatch');
    }
  }
});

test('rule readback checks declared strength, clock and conditions alongside inherited fields and use expansion', () => {
  const read = reader(conditions);
  const request = { refs: [ids.rule, ids.fallback], projection: 'clause' };
  const baseline = read('fetch', request);
  const inputs = conditions.events.find(row => row.kind === 'rule' && row.value.id === ids.rule).value.data.rule;
  assert.deepEqual(inputs.when.all[0].use, [ids.scope, ids.evening, ids.walkup]);
  // Compare each rule mutation with exactly the same member, proof references and originally selected rule.
  const changes = [
    { modality: 'must_not' },
    { time_basis: 'intake' },
    { zone: 'UTC' },
    { when: { all: [{ ...inputs.when.all[0], risk: 'low' }, inputs.when.all[1]] } },
    { when: { all: [inputs.when.all[0], { not: { any: [inputs.when.all[1].not.any[0], { manual: false }] } }] } },
    { when: { any: inputs.when.all } },
    { when: { all: [{ ...inputs.when.all[0], use: [ids.evening, ids.walkup] }, inputs.when.all[1]] } },
    { within: { all: [inputs.within.all[0], { ...inputs.within.all[1], disposition: 'released' }] } },
  ];
  const statuses = changes.map(changed => {
    const fault = mapEvents(queryFor(conditions), event => event.kind === 'rule' && event.value.id === ids.rule
      ? { ...event, value: { ...event.value, data: { ...event.value.data,
        rule: { ...event.value.data.rule, ...changed } } } } : event);
    return reader(conditions, fault)('fetch', request).status;
  });
  assert.deepEqual(statuses, changes.map(() => 'version_mismatch'));
  assert.equal(baseline.status, 'ok');
  const reference = baseline.items.find(row => row.member.id === ids.fallback).rule;
  assert.deepEqual([reference.modality, reference.time_basis, reference.zone], ['may', 'handover', 'UTC']);
});

test('publication verifies wildcard single roots and batched concrete relations', t => {
  const allQueries = (file, prior) => {
    const query = queryFor(file);
    const counts = { total: 0, wildcardSingle: 0, wildcardBatch: 0, concreteSingle: 0, concreteBatch: 0 };
    assert.ok(readback(file, request => {
      counts.total++;
      const { select } = request;
      if (select.kind === 'edge') {
        const type = (select.relation ? 'concrete' : 'wildcard') + (select.roots.length === 1 ? 'Single' : 'Batch');
        counts[type]++;
        if (!select.relation && select.roots.length === 1) assert.notEqual(select.roots[0], ids.idle);
      }
      return query(request);
    }, prior));
    return counts;
  };
  for (const [file, prior] of [[m1, undefined], [m2, m1], [noUse, m1]]) {
    t.diagnostic(JSON.stringify({ snapshot: file.view.snapshot, ...allQueries(file, prior) }));
  }
  const query = queryFor(m1);
  for (const drop of [
    (event, select) => event.kind === 'edge' && !select.relation && select.roots.length === 1,
    (event, select) => event.kind === 'edge' && select.relation === 'uses' && select.roots.length > 1,
    (event, select) => event.kind === 'gap' && !select.relation && select.roots.length === 1 && select.roots[0] === ids.gap,
  ]) {
    assert.equal(readback(m1, mapEvents(query, (event, select) => select.kind === 'edge' && drop(event, select) ? [] : event)), undefined);
  }
  const removed = m1.events.find(event => event.kind === 'edge' && event.value.edge.relation === 'uses' &&
    event.value.edge.from === ids.evening);
  const current = queryFor(noUse);
  assert.equal(readback(noUse, request => {
    const slice = current(request);
    const { select } = request;
    return select.kind === 'edge' && !select.relation && select.direction === 'out' &&
      select.roots.length === 1 && select.roots[0] === ids.evening ? { ...slice, events: [...slice.events, removed] } : slice;
  }, m1), undefined);
});
