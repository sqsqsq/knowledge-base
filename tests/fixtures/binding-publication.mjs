import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preciseReadback } from '../../examples/enterprise-reading/readback.mjs';

const capability = 'cap.binding';
const renewal = 'cap.renewal';
const save = 'use.save';
const enroll = 'use.enroll';
const clause = 'rule.enroll/high';
const proof = 'basis.request';
const question = '手工绑卡';
const point = { controls: capability, event: '开通', stage: '校验' };
const renewalRule = 'rule.renewal';
const withdrawnRule = renewalRule + '/held';
const staleRule = renewalRule + '/obsolete';
const retainedRule = renewalRule + '/retained';
const withdrawnProof = 'basis.held-only';
const withdrawnText = '仅撤回条款可用的合成授权内容';

export async function bindingPublication(root, writerKit, access) {
  const load = name => import(pathToFileURL(join(writerKit, name + '.mjs')).href);
  const app = await load('api/workspace');
  const { parsePage, renderRecord } = await load('knowledge/format');
  const { assemble } = await load('access/fragments');
  const { publish } = await load('publication/release');
  const { projectionFile } = await load('shared/projection-events');
  const [k, w, source, hooks] = ['k', 'w', 'source', 'hooks'].map(name => join(root, name));
  for (const dir of [root, k, w, source, hooks, join(k, 'kb')]) mkdirSync(dir);
  const sourceUses = join(source, 'approved-flows.txt');
  writeFileSync(sourceUses, 'use.save  保存时建立绑定\nuse.enroll  开通时读取绑定\n');
  const missingFromSource = edges => readFileSync(sourceUses, 'utf8').trim().split('\n')
    .map(line => line.split('  ')[0]).filter(id => !edges.some(edge => edge.from === id));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
  const git = (...args) => execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', ...args], { cwd: k, env, encoding: 'utf8' }).trimEnd();
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  const knowledge = { id: 'K', root: k, ref: 'refs/heads/main' };
  const records = (...rows) => {
    for (const row of rows) writeFileSync(join(k, 'kb', row.id + '.md'), renderRecord({ evidence: [], ...row }));
  };
  const commit = message => {
    git('add', '--', '.');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const use = (id, text) => ({ id, rel: 'uses', to: capability, text, kind: 'implementation', evidence: [proof] });
  const enrollment = (...links) => ({ id: enroll, type: 'Scenario', name: '绑定后开通', links });
  const rule = result => ({ id: 'rule.enroll', type: 'BusinessRule', name: '开通授权', ...point,
    applies_to: [enroll], premises: [{ id: 'active', text: '绑定有效', evidence: [proof] }],
    conditions: { risk: { type: 'enum', domain: ['high', 'low'] } },
    claims: [{ id: 'high', label: '高风险开通', text: '高风险先发起授权请求，返回' + result,
      kind: 'implementation', premises: ['active'], when: { risk: 'high' }, evidence: [proof],
      effect: { action: '发起授权请求', returns: result } }] });
  const renewalRules = (obsolete = true) => ({
    id: renewalRule, type: 'BusinessRule', name: '续办规则', controls: renewal, event: '续办',
    claims: [
      { id: 'held', text: withdrawnText, stage: '独立核验', kind: 'implementation', evidence: [withdrawnProof] },
      { id: 'retained', rev: 1, text: '续办前核对登记', stage: '常规核验', kind: 'implementation', evidence: [proof] },
      ...obsolete ? [{ id: 'obsolete', text: '旧版单独核验', stage: '旧流程', kind: 'implementation', evidence: [proof] }] : [],
    ],
  });
  records(
    { id: capability, type: 'Capability', name: '绑定', aliases: [question] },
    { id: renewal, type: 'Capability', name: '续办', aliases: ['续办登记'] },
    { id: proof, type: 'Evidence', name: '合成授权记录', location: '合成记录第 2 项', version: '首版' },
    { id: withdrawnProof, type: 'Evidence', name: withdrawnText, location: '独立授权所在处', version: '首版' },
    { id: 'object.help', type: 'Object', name: '说明' },
    { id: save, type: 'Scenario', name: '仅保存绑定', links: [use('save', '保存时建立绑定')] },
    enrollment(use('join', '开通时读取绑定'), use('crosscheck', '回执需核对同一绑定')),
    rule('等待'),
    renewalRules(),
  );
  const k1 = commit('M1 input');
  const ledger = app.publicationLedger(w);
  const targetId = 'synthetic-binding';
  const audience = 'operators';
  const catalog = new Map();
  const remote = new Map();
  const sources = new Map();
  const searchStore = new Map();
  const gaps = [
    { root: renewal, owner: renewal, relation: 'uses', direction: 'in' },
    { root: renewal, owner: 'internal.undisclosed', relation: 'uses', direction: 'in' },
  ];
  let readFault = (_, slice) => slice;
  let searchSnapshot;
  let deniedManifest;
  let day = 1;
  function document(id, revision) {
    const key = revision + '/' + id;
    if (!sources.has(key)) {
      const path = 'kb/' + id + '.md';
      const content = git('show', revision + ':' + path) + '\n';
      const parsed = parsePage(path, content);
      sources.set(key, { record: parsed.record, body: parsed.body, content, visible: true,
        origin: { namespace: 'synthetic', revision, path, blob: git('rev-parse', revision + ':' + path) } });
    }
    return sources.get(key);
  }
  function candidates(pin) {
    const snapshot = searchSnapshot ?? pin.snapshot;
    if (pin.question !== question || !searchStore.has(snapshot)) return;
    return { target: pin.target, audience: pin.audience, snapshot, refs: searchStore.get(snapshot) };
  }
  const ports = preciseReadback({
    file: snapshot => join(root, snapshot + '.json'), open: access.openProjectionFiles, assemble, catalog,
    fetch: page => remote.get(page.digest) ?? [], commitment: 'both',
    project(draft) {
      const projected = app.projectPublished(draft.view, { namespace: 'synthetic', lineage: targetId,
        semanticVersion: 'kb.reading/1', knownAt: '2026-12-0' + day + 'T00:00:00.000Z', policy: 'fixture' },
        document, [], draft.withdrawn, gaps);
      searchStore.set(projected.view.snapshot, projected.events.flatMap(event =>
        event.kind === 'member' && event.value.aliases.includes(question) ? [event.value.member.ref] : []));
      return projected;
    },
    read: (request, actual) => readFault(request, actual(request)),
    search(request) {
      const snapshot = request.projectionSnapshot;
      const result = candidates({ ...request, snapshot, question });
      const expected = catalog.get(snapshot);
      const anchor = expected?.events.find(event => event.kind === 'member' && event.value.member.id === capability);
      if (result?.snapshot === snapshot && (anchor
        ? result.refs.length === 1 && result.refs[0] === anchor.value.member.ref : result.refs.length === 0)) {
        return { ...request, proof: 'search-' + snapshot };
      }
    },
  });
  const target = { id: targetId, audience, mode: 'copy', authorize: () => true,
    authorizeRead: request => !deniedManifest || request.manifest !== deniedManifest,
    send(delivery) {
      for (const [key, pieces] of Map.groupBy(delivery.pieces, piece => piece.digest)) remote.set(key, pieces);
      return { id: delivery.id, status: 'accepted' };
    },
    fetch: page => remote.get(page.digest) ?? [], search: () => [], ...ports,
  };
  const publication = { ledger, target: name => name === targetId ? target : undefined };
  const run = app.assemble(w, { version: 'fixture', publication });
  assert.equal(run(['init', '--apply', '--config-file', '-'], JSON.stringify({
    format: 1, knowledge, sources: [{ id: 'source', kind: 'directory', root: source }],
  })).result, 'applied');
  function propose(revision, items = []) {
    const result = publish(publication, { ...knowledge, commit: revision }, { target: targetId, revision, items });
    const state = ledger.read(JSON.stringify([targetId, audience]), { candidates: { id: result.manifest } });
    return { ...state.candidates.find(row => row.id === result.manifest), manifest: result.manifest };
  }
  const verify = intent => run(['verify', '--target', targetId, '--manifest', intent.manifest]);
  const enable = (intent, group) => app.activate(publication, targetId, intent.manifest, group);
  const binding = () => app.bindPublished(publication, targetId, { tenant: 'fixture', reader: audience },
    key => ports.readback.projection.expected(key)?.view);
  const legacy = () => { throw new Error('Unexpected legacy request'); };
  legacy.binding = () => ({ task: 'task-binding', canAsk: true });
  const read = access.assemble(legacy, access.enterpriseReading({ bind: binding, cursorKey: Buffer.alloc(32, 7),
    query: ports.readback.projection.query, search: candidates }));
  const query = (op, snapshot, fields) => read({ providerV: 2, requestId: op, target: targetId, op,
    ...(op === 'open' ? { requestedSnapshot: snapshot } : { snapshot }), ...fields });
  const uses = (snapshot, direction, root, params) =>
    query('neighbors', snapshot, { roots: [root], relation: 'uses', direction, ...params });
  const prepare = snapshot => read({ v: 'kb.consume/2', requestId: 'prepare', op: 'prepare', target: targetId,
    task: 'task-binding', snapshot, goal: question,
    changes: [{ kind: '调整', item: capability, from: '原入口', to: '手工入口' }], scope: [] });

  const first = propose(k1);
  const bindingGroup = first.groups.find(group => group.group.objects.includes(enroll)).group.id;
  // The actual reverse selection reports complete and still returns two uses, but one reason is missing.
  readFault = (request, slice) => request.select.direction === 'in' && request.select.relation === 'uses'
    ? { ...slice, events: slice.events.filter(event => event.kind !== 'edge' || !event.value.edge.ref.endsWith('/crosscheck')) } : slice;
  assert.equal(verify(first).groups.find(row => row.group === bindingGroup).checked, false);
  assert.equal(binding(), undefined);
  assert.throws(() => enable(first, bindingGroup), error => error.result === 'stale_input');
  readFault = (_, slice) => slice;
  assert.equal(verify(first).result, 'verified');
  for (const { group } of first.groups) enable(first, group.id);
  const m1 = binding().current;
  const original = uses(m1, 'in', capability);
  assert.equal(original.coverage.state, 'complete');
  assert.deepEqual(new Set(original.items.map(row => row.from)), new Set([save, enroll]));
  assert.equal(original.items.length, 3);
  assert.deepEqual(missingFromSource(original.items), []);
  assert.equal(uses(m1, 'out', enroll).items.length, 2);
  assert.deepEqual(uses(m1, 'in', renewal).items, []);
  assert.equal(uses(m1, 'in', renewal).coverage.state, 'limited');
  assert.equal(uses(m1, 'out', renewal).status, 'no_match');
  assert.ok(!JSON.stringify(catalog.get(m1)).includes('internal.undisclosed'));
  const firstPage = uses(m1, 'in', capability, { pageSize: 1 });
  assert.ok(firstPage.nextCursor);
  assert.equal(uses(m1, 'in', capability, { pageSize: 1, cursor: firstPage.nextCursor }).items.length, 1);
  assert.equal(query('fetch', m1, { refs: [k1 + '/' + proof], projection: 'evidence' }).items.length, 1);
  assert.equal(query('search', m1, { question }).items[0].id, capability);
  assert.ok(prepare(m1).registration.rules.some(item => item.ref.endsWith('/' + clause)));

  day++;
  records(enrollment(use('join', '开通时读取绑定')), rule('复核中'), { id: 'object.help', type: 'Object', name: '新版说明' });
  const k2 = commit('M2 input');
  const second = propose(k2);
  const changing = second.groups.find(group => group.group.objects.includes(enroll)).group.id;
  const other = second.groups.find(group => group.group.objects.includes('object.help')).group.id;
  assert.notEqual(changing, other);
  const nextJoin = k2 + '/' + enroll + '/join';
  const missingJoin = (request, slice) => request.select.direction === 'out' && request.select.relation === 'uses'
    ? { ...slice, events: slice.events.filter(event => event.kind !== 'edge' || event.value.edge.ref !== nextJoin) } : slice;
  readFault = missingJoin;
  const partial = verify(second);
  assert.equal(partial.groups.find(row => row.group === changing).checked, false);
  assert.equal(partial.groups.find(row => row.group === other).checked, true);
  const intermediate = enable(second, other).snapshot;
  assert.equal(uses(intermediate, 'in', capability).items.length, 3);

  const mapEvents = transform => (_, slice) => ({ ...slice, events: slice.events.flatMap(transform) });
  const changeJoin = change => mapEvents(event => event.kind === 'edge' && event.value.edge.ref === nextJoin
    ? [{ ...event, value: { ...event.value, edge: { ...event.value.edge, ...change(event.value.edge) } } }] : [event]);
  const wrongCondition = mapEvents(event => event.kind === 'rule' && event.value.id === clause
    ? [{ ...event, value: { ...event.value, data: { ...event.value.data,
      clause: { ...event.value.data.clause, when: { risk: 'low' } } } } }] : [event]);
  const oldQuery = access.openProjectionFiles([join(root, m1 + '.json')]);
  for (const fault of [
    changeJoin(edge => ({ from: edge.to, to: edge.from })),
    changeJoin(() => ({ evidence: [] })),
    wrongCondition,
    request => oldQuery({ ...request, snapshot: m1 }),
    (_, slice) => ({ ...slice, view: { ...slice.view, audience: 'other' } }),
    (_, slice) => ({ ...slice, complete: false }),
    () => undefined,
  ]) {
    readFault = fault;
    assert.equal(verify(second).groups.find(row => row.group === changing).checked, false);
    assert.equal(binding().current, intermediate);
  }
  readFault = (_, slice) => slice;
  searchSnapshot = m1;
  const staleSearch = verify(second).groups.find(row => row.group === changing);
  assert.equal(staleSearch.observation.exact, 'visible');
  assert.equal(staleSearch.observation.search, 'unverified');
  assert.equal(staleSearch.checked, false);
  searchSnapshot = undefined;
  const good = verify(second).groups.find(row => row.group === changing);
  assert.equal(good.checked, true);
  assert.equal(good.observation.projectionDigest, catalog.get(good.observation.projectionSnapshot).digest);
  assert.equal(query('open', good.observation.projectionSnapshot, { purpose: 'impact' }).status, 'version_mismatch');
  readFault = missingJoin;
  assert.throws(() => enable(second, changing), error => error.result === 'stale_input');
  assert.equal(binding().current, intermediate);
  readFault = (_, slice) => slice;

  const m2 = enable(second, changing).snapshot;
  const receipt = ledger.read(JSON.stringify([targetId, audience]), { activatedReadbacks: true })
    .activatedReadbacks.find(row => row.snapshot === m2);
  const sealed = catalog.get(m2);
  assert.equal(receipt.observation.projectionDigest, sealed.digest);
  assert.deepEqual(receipt.observation.projectionView, sealed.view);
  const replacement = projectionFile({ ...sealed.view, policy: 'unverified-replacement' }, sealed.events);
  catalog.set(m2, replacement);
  readFault = (_, slice) => ({ ...slice, view: replacement.view, projectionDigest: replacement.digest });
  try {
    assert.equal(run(['verify', '--target', targetId, '--revision', k2]).result, 'unverified');
    assert.ok(!binding().views.some(view => view.snapshot === m2));
  } finally {
    readFault = (_, slice) => slice;
    catalog.set(m2, sealed);
  }
  assert.equal(run(['verify', '--target', targetId, '--revision', k2]).result, 'visible');
  assert.equal(query('open', undefined, { purpose: 'impact' }).snapshot, m2);
  const updated = uses(m2, 'in', capability);
  assert.deepEqual(new Set(updated.items.map(row => row.from)), new Set([save, enroll]));
  assert.equal(updated.items.length, 2);
  assert.deepEqual(uses(m2, 'out', enroll).items, updated.items.filter(row => row.from === enroll));
  assert.deepEqual(uses(m1, 'in', capability).items, original.items);
  const current = query('rulesFor', m2, { ...point, uses: [enroll] }).items[0];
  assert.deepEqual(current.clause.when, { risk: 'high' });
  assert.deepEqual(current.clause.effect, { action: '发起授权请求', returns: '复核中' });
  assert.deepEqual(current.context.premises[0].evidence, [k2 + '/' + proof]);
  assert.equal(query('fetch', m2, { refs: [k1 + '/' + clause], projection: 'clause' }).status, 'version_mismatch');
  const delta = app.projectionDifference(catalog.get(m1), catalog.get(m2));
  assert.ok(delta.remove.some(key => key.includes('/crosscheck')));
  assert.deepEqual(app.applyProjectionDifference(catalog.get(m1), delta), catalog.get(m2));
  const prepared = prepare(m2);
  assert.deepEqual(new Set(prepared.registration.scope.map(row => row.use)), new Set([save, enroll]));
  assert.ok(prepared.registration.rules.some(item => item.ref.endsWith('/' + clause)));
  assert.ok(query('resolve', m2, { names: [question] }).items.some(item => item.id === capability));
  assert.ok(query('history', m2, { subject: clause, range: {} }).items.length >= 2);
  assert.ok(query('diff', m2, { left: m1, right: m2, subject: clause, question, inputs: { risk: 'high' } }).items.length);
  assert.ok(query('impact', m2, { before: m1, after: m2, changes: [capability], depth: 2 }).items.length);

  // A faithful projection can reproduce a K omission. The source questions still expose it.
  day++;
  records(enrollment());
  const k3 = commit('K drops the remaining use link');
  const omitted = propose(k3);
  assert.equal(verify(omitted).result, 'verified');
  for (const { group } of omitted.groups) enable(omitted, group.id);
  const faithful = uses(binding().current, 'in', capability);
  assert.equal(faithful.coverage.state, 'complete');
  assert.deepEqual(faithful.items.map(edge => edge.from), [save]);
  assert.deepEqual(missingFromSource(faithful.items), [enroll]);

  const previous = catalog.get(binding().current);
  const oldMember = previous.events.find(event => event.kind === 'member' && event.value.member.id === staleRule);
  const oldRule = previous.events.find(event => event.kind === 'rule' && event.value.id === staleRule);
  assert.ok(oldMember && oldRule);
  const oldPoint = { controls: renewal, event: '续办', stage: '旧流程' };
  day++;
  records(renewalRules(false));
  const k4 = commit('remove one rule and its unique point, keep the page');
  const deletion = propose(k4);
  const deletionGroup = deletion.groups.find(row => row.group.objects.includes(renewalRule)).group.id;
  const checks = [];
  for (const [event, matches] of [
    [oldMember, select => select.kind === 'member' && select.refs.includes(staleRule)],
    [oldMember, select => select.kind === 'member' && select.refs.includes(oldMember.value.member.ref)],
    [oldRule, select => select.kind === 'rule' && select.ids.includes(staleRule)],
    [oldRule, select => select.kind === 'rule' && select.point?.stage === oldPoint.stage],
  ]) {
    readFault = (request, slice) => matches(request.select)
      ? { ...slice, events: [...slice.events, event] } : slice;
    checks.push(verify(deletion).groups.find(row => row.group === deletionGroup).checked);
    assert.equal(binding().current, previous.view.snapshot);
  }
  readFault = (_, slice) => slice;
  assert.equal(verify(deletion).result, 'verified');
  for (const { group } of deletion.groups) enable(deletion, group.id);
  const deleted = binding().current;
  assert.ok(catalog.get(deleted).view.revisions.includes(oldMember.value.member.revision));
  assert.equal(query('rulesFor', deleted, oldPoint).status, 'no_match');

  app.withdraw(publication, targetId, [withdrawnRule]);
  const assertWithdrawn = snapshot => {
    for (const [ref, projection] of [[withdrawnRule, 'clause'], [withdrawnProof, 'evidence']]) {
      assert.deepEqual(query('fetch', snapshot, { refs: [ref], projection }).items, []);
    }
  };
  assertWithdrawn(deleted);
  day++;
  records({ id: 'object.help', type: 'Object', name: '撤回后先更新的独立说明' });
  const k5 = commit('retain unmodified K, publish a scoped cut and an independent page');
  assert.ok(git('show', k5 + ':kb/' + renewalRule + '.md').includes(withdrawnText));
  const cut = propose(k5);
  const safeGroup = cut.groups.find(row => row.group.objects.includes('object.help')).group.id;
  const cutGroup = cut.groups.find(row => row.group.objects.includes(renewalRule)).group.id;
  const result = verify(cut);
  assert.deepEqual({ deletion: checks, withdrawnPage: result.groups.find(row => row.group === cutGroup).checked },
    { deletion: [false, false, false, false], withdrawnPage: true });
  const whileStopped = enable(cut, safeGroup).snapshot;
  assertWithdrawn(whileStopped);
  const redacted = enable(cut, cutGroup).snapshot;
  assertWithdrawn(redacted);
  const publicPage = query('fetch', redacted, { refs: [renewalRule], projection: 'record' }).items[0];
  assert.deepEqual(publicPage.record.claims.map(claim => claim.id), ['retained']);
  const retained = query('fetch', redacted, { refs: [retainedRule], projection: 'clause' }).items[0];
  assert.ok(retained.member.ref.endsWith('/' + retainedRule + '@1'));
  assert.ok(!JSON.stringify(catalog.get(redacted)).includes(withdrawnText));

  day++;
  records({ id: 'object.help', type: 'Object', name: '仅更新独立说明' });
  const k6 = commit('restore lower bound with an independent update');
  app.restore(publication, targetId, k6, [withdrawnRule]);
  const independent = propose(k6, ['object.help']);
  assert.equal(verify(independent).result, 'verified');
  const carried = enable(independent, independent.groups[0].group.id).snapshot;
  for (const snapshot of [deleted, whileStopped, redacted, carried]) assertWithdrawn(snapshot);
  assert.ok(!JSON.stringify(catalog.get(carried)).includes(withdrawnText));

  deniedManifest = m1;
  assert.equal(query('open', m1, { purpose: 'impact' }).status, 'version_mismatch');
  deniedManifest = undefined;
  app.withdraw(publication, targetId, [proof]);
  assert.equal(uses(m1, 'in', capability, { pageSize: 1, cursor: firstPage.nextCursor }).status, 'version_mismatch');
  assert.deepEqual(query('rulesFor', m1, { ...point, uses: [enroll] }).items, []);
  assert.deepEqual(query('fetch', m2, { refs: [proof], projection: 'evidence' }).items, []);
  assert.equal(uses(m2, 'in', renewal).coverage.state, 'limited');
}
