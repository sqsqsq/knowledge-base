import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { preciseReadback } from './readback.mjs';

const pageKey = ({ object, version, digest, count }) => JSON.stringify([object, version, digest, count]);

// This writer fixture performs the real local publication lifecycle. The reader gets only the sealed audience files.
export async function prepare(workspaceKit, destination) {
  const load = name => import(pathToFileURL(join(workspaceKit, name + '.mjs')).href);
  const app = await load('api/workspace');
  const { renderRecord, parsePage } = await load('knowledge/format');
  const { publish } = await load('publication/release');
  const reader = await load('api/access');
  const { assemble } = await load('access/fragments');
  const k = join(destination, 'formal-K');
  const w = join(destination, 'writer');
  const source = join(destination, 'source');
  const hooks = join(destination, 'hooks');
  const distribution = join(destination, 'audience');
  const precise = join(destination,'managed-exact');
  for (const dir of [k, w, source, hooks, distribution, precise]) mkdirSync(dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
  const git = (...args) => execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', ...args], { cwd: k, env, encoding: 'utf8' }).trimEnd();
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  mkdirSync(join(k, 'kb'));
  const knowledge = { id: 'K', root: k, ref: 'refs/heads/main' };
  const records = rows => {
    for (const row of rows) writeFileSync(join(k,'kb',row.id + '.md'), renderRecord({ evidence: [], ...row }));
  };
  const commit = message => {
    git('add', '--', '.');
    git('commit','-qm',message);
    return git('rev-parse','HEAD');
  };
  const scenario = { id: 'scenario.cabinet', type: 'Scenario', name: '自助柜领用',
    links: [{ id: 'pick', rel: 'uses', to: 'cap.pick', text: '领用', kind: 'implementation', evidence: ['proof.receipt'] }] };
  const rule = (result, depends) => ({ id: 'rule.pick', type: 'BusinessRule', name: '领用核验',
    controls: 'cap.pick', event: '申领', stage: '核验', applies_to: ['scenario.cabinet'],
    premises: [{ id: 'valid', text: '单据还在有效期', evidence: ['proof.premise'] }],
    unknown: [{ id: 'backup', text: '记录没有说明备用柜如何处理', affects: ['accepted'], evidence: ['proof.limit'] }],
    claims: [{ id: 'accepted', label: '当前柜机领用', text: result, kind: 'implementation',
      premises: ['valid'], depends_on: [depends,'external.queue'], evidence: ['proof.receipt'], effect: { returns: result } }] });
  records([
    { id: 'cap.pick', type: 'Capability', name: '设备领用', aliases: ['柜机领用'], evidence: ['proof.receipt'] },
    { id: 'proof.receipt', type: 'Evidence', name: '领用登记单', location: '合成登记单第 1 项', version: '单据一' },
    { id: 'proof.premise', type: 'Evidence', name: '有效期记录', location: '合成有效期第 1 项', version: '单据二' },
    { id: 'proof.limit', type: 'Evidence', name: '备用柜调查记录', location: '合成待核记录第 1 项', version: '单据三' },
    { id: 'object.stock', type: 'Object', name: '可用库存' },
    { id: 'object.reserve', type: 'Object', name: '待分配库存' },
    { id: 'object.manual', type: 'Object', name: '面向使用人的说明' },
    { id: 'object.restricted', type: 'Object', name: '内部库位复核' },
    scenario,
    rule('交付设备', 'object.stock'),
  ]);
  const k1 = commit('formal K1');
  git('branch','approved-k1',k1);
  const register = app.assemble(w,{ version: 'fixture' })(['init','--apply','--config-file','-'], JSON.stringify({
    format: 1, knowledge, sources: [{ id: 'source', kind: 'directory', root: source }],
  }));
  assert.equal(register.result,'applied');
  const targetId = 'equipment';
  const audience = 'staff';
  const meta = { namespace: 'synthetic', lineage: 'equipment', semanticVersion: 'kb.reading/1', policy: 'approved-set' };
  const catalog = new Map();
  const sourceBytes = new Map();
  let clock = 0;
  function file(snapshot) { return join(precise,snapshot + '.json'); }
  function platform(group, allowed) {
    const remote = new Map();
    const fetch = page => remote.get(pageKey(page)) ?? [];
    let dropExact = false;
    const precisePort = preciseReadback({ file, open: reader.openProjectionFiles, assemble, catalog,
      project: draft => app.projectPublished(draft.view,{ ...meta, knownAt:'2026-12-0' + clock + 'T00:00:00.000Z' },
        document, [], draft.withdrawn), fetch, available: () => !dropExact,
    });
    const target = {
      id: targetId, audience: group, mode: 'copy', allowed, authorize: () => true,
      send(delivery) {
        for (const [key, pieces] of Map.groupBy(delivery.pieces, pageKey)) remote.set(key, pieces);
        return { id: delivery.id, status: 'accepted' };
      },
      fetch, search: () => [],
      ...precisePort,
    };
    const ledger = app.publicationLedger(w);
    const publication = { target: name => name === targetId ? target : undefined, ledger };
    const run = app.assemble(w,{ version: 'fixture', publication });
    return { target, publication, run, ledger, drop: value => { dropExact = value; } };
  }
  const staff = platform(audience);
  const guest = platform('guest', ['object.manual']);
  const restricted = platform('restricted', ['cap.pick','rule.pick','scenario.cabinet','object.stock',
    'object.reserve','object.manual','proof.receipt','proof.limit']);
  function bindingFor(channel) {
    return app.bindPublished(channel.publication,targetId,{ tenant:'fixture',reader:channel.target.audience },
      pin => catalog.get(pin.snapshot)?.view);
  }
  const gateEvidence = {};
  function activate(channel, revision, selected, testGate = false) {
    clock++;
    const result = publish(channel.publication, { ...knowledge, commit: revision },
      { target: targetId, revision, items: selected ?? [] });
    assert.ok(result.manifest && result.groups.length);
    const verify = () => channel.run(['verify','--target',targetId,'--manifest',result.manifest]);
    const oldBinding = bindingFor(channel);
    if (testGate) {
      channel.drop(true);
      assert.equal(verify().result,'unverified');
      assert.deepEqual(bindingFor(channel),oldBinding);
      channel.drop(false);
    }
    assert.equal(verify().result,'verified');
    assert.deepEqual(bindingFor(channel),oldBinding);
    if (testGate) {
      channel.drop(true);
      assert.throws(() => app.activate(channel.publication,targetId,result.manifest,result.groups[0].group),
        error => error.result === 'stale_input');
      assert.deepEqual(bindingFor(channel),oldBinding);
      channel.drop(false);
      Object.assign(gateEvidence,{ missingPreciseReadback:'unverified', candidateNotBound:true,
        failedFinalReadbackRetained:oldBinding?.current ?? null });
    }
    for (const group of result.groups) app.activate(channel.publication,targetId,result.manifest,group.group);
    const visible = bindingFor(channel);
    assert.equal(verify().result,'verified');
    assert.deepEqual(bindingFor(channel),visible);
    return channel.ledger.read(JSON.stringify([targetId, channel.target.audience]));
  }
  function document(id, revision) {
    const cacheKey = revision + '/' + id;
    const cached = sourceBytes.get(cacheKey);
    if (cached) return cached;
    const path = 'kb/' + id + '.md';
    const content = git('show', revision + ':' + path) + '\n';
    const parsed = parsePage(path, content);
    const row = { record: parsed.record, content, body: parsed.body, visible:true,
      origin: { namespace:meta.namespace, revision, path, blob:git('rev-parse',revision + ':' + path) } };
    sourceBytes.set(cacheKey,row);
    return row;
  }
  const before = activate(staff,k1).active;
  records([{ id: 'object.manual', type: 'Object', name: '启用后的公开说明' }]);
  const k2 = commit('formal K2');
  const mixedState = activate(staff,k2,['object.manual'],true);
  const mixed = mixedState.active;
  const planned = mixedState.candidates.find(candidate => candidate.groups.some(group => group.promoted === mixed.snapshot)).plan;
  const uncached = { ...staff.publication, ledger: { ...staff.ledger,
    formal: undefined } };
  const clean = publish(uncached,{ ...knowledge,commit:k2 },{ target:targetId, revision:k2, items:[], preview:true }).plan;
  const measured = { incremental:planned.work, full:clean.work, equalProjection: planned.projection === clean.projection,
    changedPath:'kb/object.manual.md' };
  const publicView = activate(guest,k2).active;
  const restrictedView = activate(restricted,k2).active;
  records([rule('等待确认', 'object.reserve'), { id:'object.new',type:'Object',name:'新增备用设备' }]);
  const k3 = commit('formal K3');
  const after = activate(staff,k3,['rule.pick','object.new']).active;
  const originalProof = before.pages.find(page => page.object === 'proof.receipt');
  const currentProof = after.pages.find(page => page.object === 'proof.receipt');
  assert.ok(originalProof && currentProof);
  assert.notEqual(originalProof.version,currentProof.version);
  assert.equal(originalProof.digest,currentProof.digest);
  assert.equal(originalProof.count,currentProof.count);
  const originalBody = assemble(originalProof,staff.target.fetch(originalProof));
  assert.equal(originalBody.mismatch,undefined,'The original revision must remain retrievable');
  assert.deepEqual(originalBody.missing,[]);
  assert.deepEqual(assemble(currentProof,staff.target.fetch(currentProof)),originalBody);
  const released = [before, mixed, after, publicView].map(manifest => catalog.get(manifest.snapshot));
  const extra = [catalog.get(restrictedView.snapshot)];
  const [,approved,latest] = released;
  const difference = app.projectionDifference(approved,latest);
  const incremental = app.applyProjectionDifference(approved,difference);
  assert.deepEqual(incremental,latest);

  // Copies from the precise service for the standalone exercise include only ledger-authorized views.
  const binding = (channel, retained) => {
    const approved = bindingFor(channel);
    const reader = { ...approved, views: approved.views.filter(view => retained.includes(view.snapshot)) };
    const files = reader.views.map(view => view.snapshot + '.json');
    for (const name of files) {
      const snapshot = name.slice(0,-5);
      writeFileSync(join(distribution,name),readFileSync(file(snapshot)));
    }
    return { key:randomBytes(32).toString('hex'),task:'cabinet-task',files,reader };
  };
  const staffSnapshots = [before.snapshot,mixed.snapshot,after.snapshot];
  const staffBinding = binding(staff,staffSnapshots);
  const guestBinding = binding(guest,[publicView.snapshot]);
  const restrictedBinding = binding(restricted,[restrictedView.snapshot]);
  app.withdraw(staff.publication,targetId,['proof.premise','rule.pick/accepted']);
  const withdrawnBinding = binding(staff,staffSnapshots);
  for (const [name,value] of Object.entries({ staff:staffBinding,guest:guestBinding,restricted:restrictedBinding,withdrawn:withdrawnBinding })) {
    writeFileSync(join(distribution,name + '.json'),JSON.stringify(value) + '\n');
  }
  writeFileSync(join(distribution,'difference.json'),JSON.stringify(difference) + '\n');
  writeFileSync(join(distribution,'publish-evidence.json'),JSON.stringify({ measured,gateEvidence },null,2) + '\n');
  return { targetId, w, k, source, distribution, released, extra, staffBinding, guestBinding, difference, measured,
    gateEvidence, revisions:[k1,k2,k3] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const output = resolve(process.argv[3]);
  mkdirSync(output);
  const { distribution } = await prepare(resolve(process.argv[2]), output);
  process.stdout.write(distribution + '\n');
}
