import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageAccess } from '../scripts/package-access.mjs';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { prepare } from '../examples/enterprise-reading/prepare.mjs';
import { compose, composeReading } from '../examples/enterprise-reading/serve.mjs';
import { bindingPublication } from './fixtures/binding-publication.mjs';

const root = mkdtempSync(join(tmpdir(),'p6b-'));
after(() => rmSync(root,{ recursive: true, force: true }));
for (const name of ['writer-kit','offline','online','fixture','no-workspace']) mkdirSync(join(root,name));
const archives = [packageWorkspace(join(root,'out-w')), packageAccess(join(root,'out-r'))];
const tar = join(process.env.SystemRoot,'System32','tar.exe');
for (const [index, name] of ['writer-kit','offline'].entries()) execFileSync(tar,['-xf',archives[index],'-C',join(root,name)]);
execFileSync(tar,['-xf',archives[1],'-C',join(root,'online')]);
const writerKit = join(root,'writer-kit','kit');
const onlineKit = join(root,'online','kit');
const offlineKit = join(root,'offline','kit');
const demo = await prepare(writerKit,join(root,'fixture'));
const [before,mixed,latest,guest] = demo.released;
const [k1,k2,k3] = demo.revisions;
const { applyProjectionDifference } = await import(pathToFileURL(join(writerKit,'api/workspace.mjs')).href);
const { createIndex } = await import(pathToFileURL(join(writerKit,'adapters/index/build/schema.mjs')).href);
const { writeProjectionEvents } = await import(pathToFileURL(join(writerKit,'adapters/index/build/projection.mjs')).href);
const { buildIndex } = await import(pathToFileURL(join(writerKit,'adapters/index/build/build.mjs')).href);
const cleanK = await buildIndex({ root:demo.k,ref:'refs/heads/approved-k1',namespace:'synthetic',
  target:'clean-k',audience:'staff',output:join(root,'offline','clean.sqlite') },'b'.repeat(64));
const offlineApi = await import(pathToFileURL(join(offlineKit,'api/access.mjs')).href);
const onlineApi = await import(pathToFileURL(join(onlineKit,'api/access.mjs')).href);

test('a managed binding M checks parallel reasons, both directions, conditions and proofs before enablement', async () => {
  await bindingPublication(join(root, 'binding-fixture'), writerKit, onlineApi);
});

// Replay the identical event stream through the real SQLite writer and read-only installation. No parallel fixture model.
for (const { view, events } of demo.released) {
  const db = new DatabaseSync(join(root,'offline',view.snapshot + '.sqlite'));
  try {
    db.exec(createIndex);
    writeProjectionEvents(db, events, origin => origin.namespace + '/' + origin.path);
    db.prepare('INSERT INTO metadata VALUES (?,?)').run('sealed',JSON.stringify({
      ...view, format: 2, scope: view.policy, processor: 'a'.repeat(64),
      revision: view.revisions[0], sources: view.revisions.map(revision => ({ revision })),
    }));
  } finally { db.close(); }
}
function offlineBinding(reader) {
  const snapshots = reader.views.map(view => ({ snapshot: view.snapshot, path: view.snapshot === cleanK.snapshot ? 'clean.sqlite' : view.snapshot + '.sqlite', knownAt: view.knownAt }));
  writeFileSync(join(root,'offline','kb.reading.json'),JSON.stringify({ format:2, cursorKey: demo.staffBinding.key,
    targets: [{ id:reader.target, audience:reader.audience, current:reader.current, snapshots,
      principal:{ tenant:reader.tenant, reader:reader.reader }, allowed:reader.allowed, withdrawn:reader.withdrawn }] }));
}
offlineBinding(demo.staffBinding.reader);
const sql = offlineApi.readerV2(offlineApi.installationV2(join(root,'offline')));
const fetchConfig = name => join(demo.distribution, name + '.json');
const sandbox = join(root,'no-workspace');
renameSync(demo.w,join(root,'closed-writer'));
renameSync(demo.k,join(root,'closed-K'));
assert.ok(!existsSync(demo.w) && !existsSync(demo.k));
const command = new URL('../examples/enterprise-reading/serve.mjs',import.meta.url);
let sequence = 0;
function request(op, args = {}, selected = mixed.view.snapshot) {
  return { providerV:2, requestId:'read-' + ++sequence, op, target:demo.targetId, ...(op !== 'open' ? { snapshot:selected } : {}), ...args };
}
function isolated(input, binding = fetchConfig('staff')) {
  const run = spawnSync(process.execPath,['--no-experimental-sqlite',fileURLToPath(command),onlineKit,binding], {
    cwd:sandbox, input:JSON.stringify(input), encoding:'utf8', env:{ ...process.env, PATH:'' }, windowsHide:true,
  });
  assert.equal(run.status,0,run.stderr);
  return JSON.parse(run.stdout);
}
const point = { controls:'cap.pick', event:'申领', stage:'核验', uses:['scenario.cabinet'] };
const proof = k1 + '/proof.receipt';
const ruleId = 'rule.pick/accepted';
const ordinary = { v:'kb.consume/2', requestId:'consume', target:demo.targetId, task:'cabinet-task', op:'prepare',
  snapshot:mixed.view.snapshot, goal:'设备领用', changes:[{ kind:'调整', item:'cap.pick', from:'领用', to:'柜机领用' }], scope:[] };

test('a standalone public V2 and P3 consume the same mixed M as the offline SQLite reader', () => {
  const checks = [
    request('resolve',{ refs:[ruleId,'object.manual','scenario.cabinet'] }),
    request('neighbors',{ roots:['cap.pick'], relation:'uses', direction:'in' }),
    request('neighbors',{ roots:['rule.pick/valid'], relation:'depends_on', direction:'in' }),
    request('rulesFor',point),
    request('fetch',{ refs:[ruleId], projection:'clause' }),
    request('fetch',{ refs:['rule.pick/valid'], projection:'premise' }),
    request('fetch',{ refs:[proof], projection:'evidence' }),
  ];
  for (const query of checks) {
    const actual = isolated(query);
    const expected = sql(query);
    assert.ok(actual.items.length,JSON.stringify({ query,actual }));
    assert.equal(actual.status,expected.status,JSON.stringify(query));
    assert.deepEqual(actual.items,expected.items,JSON.stringify(query));
  }
  const result = isolated(checks[0]).items;
  assert.equal(result.find(row => row.id === ruleId).revision,k1);
  assert.equal(result.find(row => row.id === 'object.manual').revision,k2);
  const ruling = isolated(checks[3]);
  assert.equal(ruling.coverage.state,'complete');
  assert.ok(ruling.items[0].context.unknown.length);
  assert.equal(ruling.items[0].context.premises[0].evidence[0],k1 + '/proof.premise');
  assert.equal(ruling.items[0].context.unknown[0].evidence[0],k1 + '/proof.limit');
  const prepared = isolated(ordinary);
  const legacy = () => { throw new Error('V1 may not answer V2'); };
  legacy.binding = () => ({ task:ordinary.task, canAsk:true });
  const offline = offlineApi.assemble(legacy,offlineApi.installationV2(join(root,'offline')))(ordinary);
  assert.deepEqual(prepared.registration.rules,JSON.parse(JSON.stringify(offline.registration.rules)));
  const judgment = prepared.findings.find(row => row.judgment?.use === 'scenario.cabinet').judgment;
  assert.equal(judgment.coverage,'complete');
  assert.ok(judgment.findings.some(row => row.rule.id === ruleId && row.state === 'unknown'));
  assert.ok(prepared.registration.rules.some(row => row.ref === k1 + '/' + ruleId));
  assert.equal(existsSync(join(onlineKit,'publication')),false);
});

test('managed time cutoffs compare authorized versions as instants across date and offset spellings', async t => {
  const { projectionFile } = await import(pathToFileURL(join(writerKit,'shared/projection-events.mjs')).href);
  const reader = demo.staffBinding.reader;
  const versions = [[before, '2030-05-04T02:00:00+08:00'], [mixed, '2030-05-03T18:00:00.500Z']];
  const files = [];
  const views = versions.map(([entry, knownAt], index) => {
    const file = join(root, 'time-projection-' + index + '.json');
    const projected = projectionFile({ ...entry.view, knownAt }, entry.events);
    writeFileSync(file, JSON.stringify(projected));
    files.push(file);
    return { ...reader.views.find(view => view.snapshot === entry.view.snapshot), knownAt, projectionDigest: projected.digest };
  });
  const config = join(root, 'time-managed.json');
  writeFileSync(config, JSON.stringify({ ...demo.staffBinding, files, reader: { ...reader, current: views[1].snapshot, views } }));
  await t.test('UTC cutoff selects the latest eligible instant despite literal order and reports the actual earliest view', () => {
    const newer = isolated(request('open',{ purpose:'核对较后已知版本', knownAt:'2030-05-03T18:01:00Z' }),config);
    assert.equal(newer.snapshot, views[1].snapshot);
    assert.equal(newer.items[0].retained.from, views[0].knownAt);
  });
  await t.test('offset cutoffs match consumption and the bound audience still controls reads', () => {
    const knownAt = '2030-05-04T02:00:00.100+08:00';
    assert.equal(isolated(request('open',{ purpose:'核对偏移时点', knownAt }),config).snapshot, views[0].snapshot);
    const { snapshot: _observed, ...prepare } = ordinary;
    assert.equal(isolated({ ...prepare, knownAt, eventAt:'2026-02-01' },config).snapshot, views[0].snapshot);
    assert.equal(isolated(request('open',{ purpose:'禁止读取外部目标', target:'foreign-time-target', knownAt }),config).status,'denied');
  });
  await t.test('the managed history cursor continues in instant order within the time range', () => {
    const query = request('history',{ subject:ruleId, range:{ from:'2030-05-04T02:00:00+08:00' }, pageSize:1 },views[1].snapshot);
    const first = isolated(query,config);
    assert.deepEqual(first.items.map(row => row.snapshot), [views[0].snapshot]);
    assert.ok(first.nextCursor);
    const second = isolated({ ...query, cursor:first.nextCursor },config);
    assert.deepEqual(second.items.map(row => row.snapshot), [views[1].snapshot]);
    assert.equal(second.nextCursor,undefined);
  });
});

test('the exact service binds scope, exact revisions and both publication commitments', async () => {
  const staff = demo.staffBinding;
  const config = join(root,'controlled.json');
  const use = (reader, files = staff.files) =>
    writeFileSync(config,JSON.stringify({ ...staff, reader, files: files.map(path => join(demo.distribution,path)) }));
  const opened = request('open',{ requestedSnapshot:mixed.view.snapshot, purpose:'impact' });
  const originalScope = isolated(opened).items[0].readableScope;
  const firstPage = request('resolve',{ refs:['cap.pick','object.manual'], pageSize:1 });
  const cursor = isolated(firstPage).nextCursor;
  assert.ok(cursor);
  assert.equal(isolated({ ...firstPage, cursor }).items.length,1);
  use({ ...staff.reader, withdrawn:['proof.receipt'] });
  assert.equal(isolated({ ...firstPage, cursor },config).status,'version_mismatch');
  const scope = isolated(opened,config);
  assert.equal(scope.coverage.restricted,true);
  assert.equal(scope.coverage.state,'complete');
  assert.deepEqual(scope.gaps,[]);
  assert.notEqual(scope.items[0].readableScope,originalScope);
  assert.equal(isolated(request('rulesFor',point),config).items.length,0);
  assert.equal(isolated(request('fetch',{ refs:[proof],projection:'evidence' }),config).items.length,0);
  const wrong = isolated(request('fetch',{ refs:[k3 + '/' + ruleId],projection:'clause' }));
  assert.equal(wrong.status,'version_mismatch');
  assert.equal(isolated({ ...opened, target:'another-target' }).status,'denied');
  assert.equal(isolated({ ...opened, audience:'guest' }).status,'invalid_request');

  offlineBinding(demo.guestBinding.reader);
  const other = isolated(request('open',{ purpose:'impact' }),fetchConfig('guest'));
  assert.equal(other.snapshot,guest.view.snapshot);
  assert.equal(other.coverage.restricted,true);
  assert.equal(isolated(opened,fetchConfig('guest')).status,'version_mismatch');
  const hidden = request('resolve',{ refs:['object.restricted','object.manual'] },guest.view.snapshot);
  assert.deepEqual(isolated(hidden,fetchConfig('guest')).items,sql(hidden).items);
  assert.deepEqual(isolated(hidden,fetchConfig('guest')).items.map(row => row.id),['object.manual']);

  const latestView = staff.reader.views.find(view => view.snapshot === latest.view.snapshot);
  use({ ...staff.reader, views:staff.reader.views.map(view => view === latestView ? { ...view, commitment:'both' } : view) });
  const needBoth = request('open',{ purpose:'impact' });
  assert.equal(isolated(needBoth,config).status,'unavailable');
  use({ ...staff.reader, views:staff.reader.views.map(view => view === latestView
    ? { ...view, commitment:'both', search:'verified' } : view) });
  assert.equal(isolated(needBoth,config).status,'unavailable');
  const searchFile = join(root,'search-candidates.json');
  writeFileSync(searchFile,JSON.stringify({ target:demo.targetId, audience:'staff', snapshot:latest.view.snapshot,
    refs:[k1 + '/' + ruleId,'object.invented'] }));
  const call = await compose(onlineKit,config,undefined, () => JSON.parse(readFileSync(searchFile,'utf8')));
  assert.equal(call(needBoth).snapshot,latest.view.snapshot);
  const search = call(request('search',{ question:'设备领用' },latest.view.snapshot));
  assert.equal(search.status,'partial');
  assert.deepEqual(search.items,[]);
  assert.equal(call(request('rulesFor',point,latest.view.snapshot)).items[0].member.revision,k3);
});

test('a missing proof fragment limits reads separately from a declared unknown', async () => {
  const exactPath = join(root,'proof-fragment.json');
  const input = mixed.events.find(event => event.kind === 'member' && event.value.member.ref === proof);
  writeFileSync(exactPath, JSON.stringify(input));
  const baseQuery = onlineApi.openProjectionFiles(demo.staffBinding.files.map(file => join(demo.distribution,file)));
  const transport = query => {
    const slice = baseQuery(query);
    if (!slice?.events.some(event => event.kind === 'member' && event.value.member.ref === proof)) return slice;
    const rest = slice.events.filter(event => event.kind !== 'member' || event.value.member.ref !== proof);
    try { return { ...slice, events:[...rest,JSON.parse(readFileSync(exactPath,'utf8'))] }; }
    catch { return { ...slice, events:rest, complete:false }; }
  };
  const call = await compose(onlineKit,fetchConfig('staff'),transport);
  assert.equal(call(request('rulesFor',point)).coverage.state,'complete');
  unlinkSync(exactPath);
  const partial = call(request('rulesFor',point));
  assert.equal(partial.status,'partial');
  assert.equal(partial.coverage.state,'limited');
  assert.deepEqual(partial.items,[]);
  assert.ok(call(request('fetch',{ refs:['object.manual'],projection:'record' })).items.length);
  const prepared = call(ordinary);
  assert.deepEqual(prepared.registration.rules,[]);
  assert.ok(prepared.gaps.length);
  const edited = await compose(onlineKit,fetchConfig('staff'), query => {
    const slice = baseQuery(query);
    return { ...slice, events:slice.events.map(event => event.kind === 'member' && event.value.member.ref === proof
      ? { ...event, value: { ...event.value, payload: { ...event.value.payload, content:'unverified bytes' } } } : event) };
  });
  assert.equal(edited(request('fetch',{ refs:[proof],projection:'evidence' })).status,'version_mismatch');
  const scopedFile = join(root,'proof-scoped.json');
  writeFileSync(scopedFile,JSON.stringify({ ...demo.staffBinding,
    reader: { ...demo.staffBinding.reader, withdrawn:['object.restricted'] } }));
  const associationsMissing = await compose(onlineKit,scopedFile, query => {
    const slice = baseQuery(query);
    return query.select.kind === 'evidenceUse' ? { ...slice, events:[], complete:false } : slice;
  });
  const withheld = associationsMissing(request('fetch',{ refs:[proof],projection:'evidence' }));
  assert.equal(withheld.status,'partial');
  assert.deepEqual(withheld.items,[]);
  assert.equal(withheld.coverage.restricted,true);
});

test('publication differences and transitive impact keep old and new edges independent', () => {
  offlineBinding(demo.staffBinding.reader);
  const q = request('impact',{ before:mixed.view.snapshot, after:latest.view.snapshot,
    changes:['object.stock','object.reserve'], depth:3 },latest.view.snapshot);
  const compared = isolated(q);
  const offline = sql(q);
  assert.deepEqual(compared.items,offline.items);
  const removed = compared.items.find(row => row.id === ruleId && row.before.some(edge => edge.to === 'object.stock'));
  const added = compared.items.find(row => row.id === ruleId && row.after.some(edge => edge.to === 'object.reserve'));
  assert.ok(removed?.changed && added?.changed);
  assert.deepEqual(removed.after,[]);
  assert.deepEqual(added.before,[]);
  assert.ok(demo.difference.upsert.some(row => row.event.kind === 'rule' && row.event.value.id === ruleId));
  assert.ok(demo.difference.remove.some(key => key.includes('object.stock')));
  assert.throws(() => applyProjectionDifference(before,demo.difference), /does not match its base/);
  const incomplete = { ...demo.difference, upsert: demo.difference.upsert.slice(1) };
  assert.throws(() => applyProjectionDifference(mixed,incomplete), /did not reproduce/);
  const diff = isolated(request('diff',{ left:mixed.view.snapshot, right:latest.view.snapshot,
    subject:ruleId, question:'领用结果', inputs:{} },latest.view.snapshot));
  assert.equal(diff.items[0].change,'content');
  assert.ok(diff.items[0].results?.after);
});

test('formal-only premise and unknown proofs survive real publication, and current authority revokes historical reads', () => {
  const ids = ['proof.premise', 'proof.limit'].map(id => k1 + '/' + id);
  const query = request('rulesFor', point);
  const online = isolated(query);
  offlineBinding({ ...demo.staffBinding.reader, target:'clean-k', current:cleanK.snapshot, views:[{ ...cleanK }] });
  const fromCleanK = sql({ ...query, target:'clean-k', snapshot:cleanK.snapshot });
  offlineBinding(demo.staffBinding.reader);
  assert.equal(online.coverage.state, 'complete');
  assert.deepEqual(online.items, JSON.parse(JSON.stringify(fromCleanK.items)));
  assert.deepEqual(online.items[0].context.premises[0].evidence, [ids[0]]);
  assert.deepEqual(online.items[0].context.unknown[0].evidence, [ids[1]]);
  assert.deepEqual(isolated(request('fetch',{ refs:ids, projection:'evidence' })).items.map(item => item.member.ref),ids);
  const hidden = isolated(request('open',{ purpose:'impact' }),fetchConfig('restricted'));
  assert.equal(hidden.coverage.restricted,true);
  const exposed = isolated(request('rulesFor',point,hidden.snapshot),fetchConfig('restricted'));
  assert.deepEqual(exposed.items,[]);
  for (const snapshot of [mixed.view.snapshot,latest.view.snapshot]) {
    const withheld = isolated(request('rulesFor',point,snapshot),fetchConfig('withdrawn'));
    assert.deepEqual(withheld.items,[]);
    assert.equal(withheld.coverage.restricted,true);
    assert.deepEqual(isolated(request('fetch',{ refs:[ids[0]], projection:'evidence' },snapshot),fetchConfig('withdrawn')).items,[]);
  }
});

test('dependency reverse lookup distinguishes an unknown key, an external dependency and a known empty result', () => {
  offlineBinding(demo.staffBinding.reader);
  for (const [item,status] of [['object.typo','partial'], ['external.queue','ok'], ['object.manual','no_match']]) {
    const query = request('neighbors',{ roots:[item], relation:'depends_on',direction:'in' });
    const online = isolated(query);
    const offline = sql(query);
    assert.equal(online.status,status);
    assert.equal(online.coverage.state,offline.coverage.state);
    assert.deepEqual(online.items,offline.items);
    if (item === 'external.queue') assert.ok(online.items.some(row => row.to === item && row.from === ruleId));
  }
});

test('precise history retains all revisions and fragment loss does not masquerade as a change', async () => {
  offlineBinding(demo.staffBinding.reader);
  const fixed = latest.view.snapshot;
  const ref = k3 + '/' + ruleId;
  const range = {};
  const qHistory = request('history',{ subject:ref,range },fixed);
  const qStable = request('history',{ subject:ruleId,range },fixed);
  const expected = isolated(qStable);
  assert.equal(expected.items.length,3);
  assert.deepEqual(isolated(qHistory).items,expected.items);
  assert.deepEqual(sql(qHistory).items,expected.items);
  const compare = request('diff',{ left:mixed.view.snapshot,right:fixed,subject:ruleId,question:'领用结果',inputs:{} },fixed);
  const baseQuery = onlineApi.openProjectionFiles(demo.staffBinding.files.map(file => join(demo.distribution,file)));
  for (const damaged of [mixed.view.snapshot,fixed]) {
    const app = await compose(onlineKit,fetchConfig('staff'), query => {
      const slice = baseQuery(query);
      return query.snapshot === damaged && query.select.kind === 'member'
        ? { ...slice, events:slice.events.filter(event => event.kind !== 'member' || event.value.member.id !== ruleId),
          complete: !query.select.refs.some(id => id === ruleId || id.endsWith('/' + ruleId)) }
        : slice;
    });
    const result = app(compare);
    assert.equal(result.status,'partial');
    assert.equal(result.items.length,0);
    const history = app(qStable);
    assert.equal(history.status,'partial');
    assert.ok(history.gaps.length);
  }
  assert.equal(isolated(compare).items[0].change,'content');
  const added = isolated({ ...compare, subject:'object.new' });
  assert.equal(added.items[0].change,'added');
});

test('real Git incremental publication matches full projection and keeps an unverified exact view private', () => {
  assert.deepEqual(demo.measured.incremental,{ mode:'incremental',blobsRead:1,pagesProjected:1 });
  assert.ok(demo.measured.full.blobsRead > 1 && demo.measured.full.pagesProjected > 1);
  assert.equal(demo.measured.equalProjection,true);
  assert.equal(demo.measured.changedPath,'kb/object.manual.md');
  assert.deepEqual(demo.gateEvidence,{ missingPreciseReadback:'unverified',candidateNotBound:true,
    failedFinalReadbackRetained:before.view.snapshot });
  assert.equal(demo.staffBinding.reader.current,latest.view.snapshot);
  assert.ok(demo.staffBinding.reader.views.every(view => !view.snapshot.startsWith('candidate-')));
});

test('a managed three-page publication crosses an evidence page in a formal K larger than 64 MiB', async t => {
  const repo = join(root,'large-partition-K');
  const holder = join(root,'large-partition-W');
  const empty = join(root,'large-partition-S');
  const hooks = join(root,'large-partition-hooks');
  for (const dir of [repo,holder,empty,hooks]) mkdirSync(dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env,{ GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_NOSYSTEM:'1' });
  const git = (...args) => execFileSync('git.exe',['-c','core.hooksPath=' + hooks,'-c','user.name=Fixture',
    '-c','user.email=fixture@example.invalid',...args],{ cwd:repo,env,encoding:'utf8' }).trimEnd();
  git('init','-q','-b','main','--template=' + hooks);
  mkdirSync(join(repo,'kb'));
  const app = await import(pathToFileURL(join(writerKit,'api/workspace.mjs')).href);
  const { renderRecord,parsePage } = await import(pathToFileURL(join(writerKit,'knowledge/format.mjs')).href);
  const { publish } = await import(pathToFileURL(join(writerKit,'publication/release.mjs')).href);
  const { assemble } = await import(pathToFileURL(join(writerKit,'access/fragments.mjs')).href);
  const write = row => writeFileSync(join(repo,'kb',row.id + '.md'),renderRecord({ evidence:[],...row }));
  const payload = 'x'.repeat(1_950_000);
  for (let i=0;i<36;i++) {
    const id = 'unselected.' + i;
    writeFileSync(join(repo,'kb',id + '.md'),renderRecord({ id,type:'Object',name:id,evidence:[] }) + '\n' + payload);
  }
  write({ id:'cap.partition',type:'Capability',name:'分区盘点' });
  write({ id:'proof.partition',type:'Evidence',name:'跨页证据',location:'合成盘点单',version:'1' });
  const rule = description => ({ id:'rule.partition',type:'BusinessRule',name:'盘点办法',controls:'cap.partition',
    event:'盘点',stage:'受理',premises:[{ id:'checked',text:'已核对仓位',evidence:['proof.partition'] }],
    claims:[{ id:'confirm',kind:'implementation',text:description,premises:['checked'],effect:{ returns:description } }] });
  write(rule('库存已确认'));
  git('add','--','.');
  git('commit','-qm','large formal K');
  const tree = git('ls-tree','-rl','HEAD');
  const bytes = tree.split('\n').reduce((total,line) => total+Number(/^\d+ blob [a-f0-9]+ +([\d]+)\t/.exec(line)?.[1] ?? 0),0);
  assert.ok(bytes > 64 * 1024 * 1024);
  const knowledge = { id:'K',root:repo,ref:'refs/heads/main' };
  const remote = new Map();
  const partition = ['cap.partition','proof.partition','rule.partition'].map(object => ({ object,path:'kb/' + object + '.md' }));
  const target = { id:'partition-demo',audience:'staff',mode:'copy',partition,authorize:() => true,
    send(delivery) {
      for (const [digest,parts] of Map.groupBy(delivery.pieces,row => row.digest)) remote.set(digest,parts);
      return { id:delivery.id,status:'accepted' };
    },
    fetch: page => remote.get(page.digest) ?? [],search:() => [],
  };
  const ledger = app.publicationLedger(holder);
  const port = { target: name => name === target.id ? target : undefined,ledger };
  const run = app.assemble(holder,{ version:'fixture',publication:port });
  assert.equal(run(['init','--apply','--config-file','-'],JSON.stringify({ format:1,knowledge,
    sources:[{ id:'empty',kind:'directory',root:empty }] })).result,'applied');
  const scope = JSON.stringify([target.id,target.audience]);
  function activate(revision) {
    const pending = publish(port,{ ...knowledge,commit:revision },{ target:target.id,revision,items:['rule.partition'] });
    assert.equal(run(['verify','--target',target.id,'--manifest',pending.manifest]).result,'verified');
    for (const item of pending.groups) app.activate(port,target.id,pending.manifest,item.group);
    const state = ledger.read(scope);
    return { work:state.candidates.find(entry => entry.id === pending.manifest).plan.work, manifest:state.active };
  }
  const start = git('rev-parse','HEAD');
  const incompleteTarget = { ...target, id:'missing-proof', partition:partition.filter(page => page.object !== 'proof.partition') };
  assert.throws(() => publish({ ...port,target:() => incompleteTarget },{ ...knowledge,commit:start },
    { target:incompleteTarget.id,revision:start,items:['rule.partition'] }),
    error => error.result === 'unavailable' && /跨页依据/.test(error.message));
  const original = activate(start);
  assert.equal(original.work.blobsRead,3);
  assert.equal(original.manifest.limited,true);
  assert.ok(original.manifest.pages.some(page => page.object === 'proof.partition'));
  write(rule('库存待确认'));
  git('add','--','kb/rule.partition.md');
  git('commit','-qm','one formal member changes');
  const revision = git('rev-parse','HEAD');
  const incremental = activate(revision);
  const clean = publish({ ...port,ledger:{ ...ledger,formal:undefined } },{ ...knowledge,commit:revision },
    { target:target.id,revision,items:[],preview:true }).plan;
  const saved = ledger.read(scope).candidates.at(-1).plan;
  assert.equal(incremental.work.mode,'incremental');
  assert.equal(incremental.work.blobsRead,1);
  assert.equal(saved.projection,clean.projection);
  t.diagnostic(JSON.stringify({ formalBytes:bytes, initial:original.work, update:incremental.work,
    changedPath:'kb/rule.partition.md', clean:clean.work, identical:saved.projection === clean.projection }));
  const projected = app.projectPublished(incremental.manifest,{
    namespace:'large-partition',lineage:knowledge.ref,knownAt:'2026-12-10T00:00:00.000Z',
    semanticVersion:'kb.reading/1',policy:'registered-partition',
  },(id,version) => {
    const path = partition.find(row => row.object === id).path;
    const content = git('show',version + ':' + path);
    const parsed = parsePage(path,content);
    return { ...parsed,visible:true,content,origin:{ namespace:'large-partition',revision:version,path,
      blob:git('rev-parse',version + ':' + path) } };
  });
  assert.ok(projected.events.some(event => event.kind === 'rule' && event.value.data.context.premises[0].evidence.length === 1));
  assert.ok(projected.events.every(event => event.kind !== 'member' || !event.value.member.page.startsWith('unselected.')));
  const activeSnapshot = incremental.manifest.snapshot;
  const activeBeforeMove = ledger.read(scope).version;
  mkdirSync(join(repo,'kb','rules'));
  git('mv','--','kb/rule.partition.md','kb/rules/rule.partition.md');
  git('commit','-qm','move the rule without changing its identity');
  const moved = git('rev-parse','HEAD');
  const sourceWithMove = { ...knowledge,commit:moved };
  const requestWithMove = { target:target.id,revision:moved,items:[] };
  const coldPort = { ...port,ledger:{ ...ledger,formal:undefined } };
  const badPath = error => error.result === 'stale_input' && /登记位置/.test(error.message);
  assert.throws(() => publish(coldPort,sourceWithMove,{ ...requestWithMove,preview:true }),badPath);
  assert.throws(() => publish(port,sourceWithMove,requestWithMove),badPath);
  assert.equal(ledger.read(scope).version,activeBeforeMove);
  assert.equal(ledger.read(scope).active.snapshot,activeSnapshot);
  assert.ok(ledger.read(scope).active.pages.some(page => page.object === 'rule.partition'));

  target.partition = partition.map(page => page.object === 'rule.partition'
    ? { ...page,path:'kb/rules/rule.partition.md' } : page);
  const revised = publish(port,sourceWithMove,{ ...requestWithMove,preview:true }).plan;
  const rebuilt = publish(coldPort,sourceWithMove,{ ...requestWithMove,preview:true }).plan;
  assert.deepEqual(revised.groups,rebuilt.groups);
  assert.equal(revised.projection,rebuilt.projection);
  assert.equal(publish(port,sourceWithMove,requestWithMove).result,'unchanged');
  assert.ok(ledger.read(scope).active.pages.some(page => page.object === 'rule.partition'));

  target.partition = target.partition.filter(page => page.object !== 'rule.partition');
  const removed = publish(port,sourceWithMove,requestWithMove);
  assert.ok(ledger.read(scope).candidates.find(row => row.id === removed.manifest).plan.groups.some(group =>
    group.removed.includes('rule.partition')));
  assert.equal(run(['verify','--target',target.id,'--manifest',removed.manifest]).result,'verified');
  for (const item of removed.groups) app.activate(port,target.id,removed.manifest,item.group);
  assert.ok(!ledger.read(scope).active.pages.some(page => page.object === 'rule.partition'));
  t.diagnostic('A stale path leaves the active manifest unchanged; correcting the path preserves the rule; dropping the registration removes it.');
});

test('an empty, failed, mismatched or withheld search never reads as one another', async () => {
  const staff = demo.staffBinding;
  const view = staff.reader.views.find(row => row.snapshot === latest.view.snapshot);
  const bindSearch = (name, reader = staff.reader) => {
    const file = join(root, name + '-search.json');
    writeFileSync(file, JSON.stringify({ ...staff, files: staff.files.map(path => join(demo.distribution, path)),
      reader: { ...reader, views: reader.views.map(row => row.snapshot === view.snapshot ? { ...row, search: 'verified' } : row) } }));
    return file;
  };
  const config = bindSearch('staff');
  const key = { target: demo.targetId, audience: 'staff', snapshot: latest.view.snapshot };
  const hit = k1 + '/' + ruleId;
  const learn = { v: 'kb.consume/2', target: demo.targetId, op: 'prepare', snapshot: latest.view.snapshot,
    goal: '设备领用', purpose: 'explain', changes: [], scope: [] };
  const professional = { ...ordinary, snapshot: latest.view.snapshot };
  const cases = [
    // [what the search service did, read status, candidate state, next action]
    ['found', () => ({ ...key, refs: [ruleId] }), 'partial', 'hits', 'continue'],
    ['nothing matched', () => ({ ...key, refs: [] }), 'partial', 'empty', 'refine'],
    ['matched part of the pages', () => ({ ...key, refs: [ruleId], complete: false }), 'partial', 'limited', 'resolve'],
    ['matched an unknown reference', () => ({ ...key, refs: [ruleId, 'object.invented'] }), 'partial', 'limited', 'resolve'],
    ['returned nothing', () => undefined, 'unavailable', undefined, 'retry'],
    ['returned another target', () => ({ ...key, target: 'another', refs: [ruleId] }), 'unavailable', undefined, 'retry'],
    ['returned a damaged answer', () => ({ ...key, refs: 'rule' }), 'unavailable', undefined, 'retry'],
    ['threw', () => { throw new Error('connection reset at private-host'); }, 'unavailable', undefined, 'retry'],
    ['said it was down', () => ({ status: 'unavailable' }), 'unavailable', undefined, 'retry'],
    ['lagged behind', () => ({ ...key, snapshot: mixed.view.snapshot, refs: [hit] }), 'version_mismatch', undefined, 'rebind'],
    ['refused', () => ({ status: 'denied' }), 'denied', undefined, undefined],
  ];
  for (const [what, search, status, candidateState, action] of cases) {
    const call = await compose(onlineKit, config, undefined, search);
    const answer = call(request('search', { question: '设备领用' }, latest.view.snapshot));
    assert.equal(answer.status, status, what + JSON.stringify(answer));
    assert.equal(answer.candidateState, candidateState, what);
    assert.doesNotMatch(JSON.stringify(answer), /private-host/);

    // A known reference is still read at its own version. Without one, a failed search stays a failure.
    const known = call({ ...professional, requestId: 'known' });
    const open = call({ ...learn, requestId: 'open' });
    if (status === 'denied') {
      for (const row of [known, open]) assert.ok(row.status === 'denied' && !row.search, what + JSON.stringify(row));
      continue;
    }
    assert.equal(known.search.action, action, what + JSON.stringify(known.search));
    assert.equal(known.search.candidateState, candidateState, what);
    assert.ok(known.registration.rules.length, what);
    assert.ok(known.registration.rules.every(row => !row.context || JSON.stringify(row).includes(k3) || JSON.stringify(row).includes(k1)), what);
    const failed = action === 'retry' || action === 'rebind';
    assert.equal(known.gaps.some(gap => /检索/.test(gap)), failed, what + known.gaps);
    if (failed && open.grounding) assert.equal(open.grounding.complete, false, what);
    if (action === 'rebind') assert.equal(open.status, 'version_mismatch', what);
    else {
      assert.equal(open.search.action, action, what + JSON.stringify(open.search));
      assert.equal(open.registration.rules.length > 0, candidateState !== 'empty' && status === 'partial', what);
    }
  }

  // A limited reader learns that nothing was shown, never whether something was withheld.
  const limited = await compose(onlineKit, bindSearch('withdrawn', { ...staff.reader, withdrawn: ['object.restricted'] }), undefined,
    () => ({ ...key, refs: ['object.restricted'] }));
  const blank = await compose(onlineKit, bindSearch('withdrawn', { ...staff.reader, withdrawn: ['object.restricted'] }), undefined,
    () => ({ ...key, refs: [] }));
  const [withheld, none] = [limited, blank].map(call => call(request('search', { question: '设备领用', pageSize: 5 }, latest.view.snapshot)));
  assert.equal(withheld.candidateState, 'limited');
  assert.deepEqual({ ...withheld, requestId: none.requestId }, none);

  // Losing the service later does not remove what an earlier answer established, and repeating the same call stops.
  const { api, v2 } = await composeReading(onlineKit, config, undefined, query => search(query));
  let search = () => ({ ...key, refs: [ruleId] });
  let checkpoint;
  const bound = () => { throw new Error('No legacy provider is configured'); };
  bound.binding = (_target, task) => ({ task, canAsk: true, ...checkpoint ? { checkpoint } : {} });
  const call = api.assemble(bound, v2);
  const first = call({ ...professional, requestId: 'first' });
  checkpoint = first.checkpoint ?? first.investigation?.checkpoint;
  assert.ok(checkpoint, JSON.stringify(Object.keys(first)));
  search = () => undefined;
  const second = call({ ...professional, requestId: 'second' });
  assert.deepEqual(second.investigation?.removed ?? [], []);
  assert.equal(second.registration.rules.length, first.registration.rules.length);
  checkpoint = second.checkpoint ?? second.investigation?.checkpoint;
  assert.equal(second.search.action, 'retry');
  assert.equal(call({ ...professional, requestId: 'third' }).search.action, 'stop');
});

test('members of one snapshot keep their own revisions when read back', async () => {
  const call = await compose(onlineKit, fetchConfig('staff'));
  const at = mixed.view.snapshot;
  const found = call(request('resolve', { refs: mixed.events.flatMap(event => event.kind === 'member' &&
    event.value.member.kind === 'record' ? [event.value.member.id] : []) }, at)).items;
  const revision = ref => ref.slice(0, ref.indexOf('/'));
  const one = found[0];
  const other = found.find(row => revision(row.ref) !== revision(one.ref));
  assert.ok(other, 'one snapshot holds members of different revisions');
  const read = refs => call(request('fetch', { refs, projection: 'record' }, at));
  const both = read([one.ref, other.ref]);
  assert.deepEqual(both.items.map(row => (row.member ?? row).ref).sort(), [one.ref, other.ref].sort());
  // Reusing the first revision for the second member loses it, and the answer may not look complete.
  const wrong = revision(one.ref) + other.ref.slice(other.ref.indexOf('/'));
  const spliced = read([one.ref, wrong]);
  assert.ok(!spliced.items?.some(row => (row.member ?? row).id === other.id), JSON.stringify(spliced));
  assert.deepEqual([both.status, spliced.status, spliced.coverage.state, read([wrong]).status], ['ok', 'partial', 'limited', 'version_mismatch']);
});

test('a combined relation read that drops what each start proves is not taken as an unrestricted rule', async () => {
  const { api, v2 } = await composeReading(onlineKit, fetchConfig('staff'));
  const bound = () => { throw new Error('No legacy provider is configured'); };
  bound.binding = (_target, task) => ({ task, canAsk: true });
  // Two confirmed starts are read together. Hits that only share words no longer join them.
  const run = reader => api.assemble(bound, reader)({ ...ordinary, requestId: 'multi', changes: [{ ...ordinary.changes[0], joins: ['rule.pick'] }] });
  const drops = input => {
    const answer = v2(input);
    return input.op === 'neighbors' && input.roots.length > 1 ? { ...answer, items: [], status: 'no_match',
      coverage: { ...answer.coverage, state: 'complete' }, gaps: [] } : answer;
  };
  // The shipped provider answers a combined read with exactly what each start proves on its own.
  const roots = ['cap.pick', 'scenario.cabinet', 'rule.pick/accepted'];
  const edges = (asked, relation, direction) => (v2(request('neighbors', { roots: asked, relation, direction })).items ?? [])
    .map(edge => JSON.stringify(edge)).sort();
  for (const relation of ['uses', 'applies_to', 'controls']) for (const direction of ['in', 'out']) {
    assert.deepEqual(edges(roots, relation, direction), [...new Set(roots.flatMap(root => edges([root], relation, direction)))].sort(), relation + direction);
  }
  const right = run(v2), wrong = run(drops);
  assert.deepEqual(right.registration.scope.map(row => row.use), ['scenario.cabinet']);
  assert.deepEqual(wrong.registration.scope.map(row => row.use), ['scenario.cabinet'], 'the scope the clause names is still there');
  assert.equal(wrong.status, 'partial');
  assert.ok(wrong.gaps.some(gap => /适用范围可能未取全/.test(gap)), JSON.stringify(wrong.gaps));
  assert.ok(!right.gaps.some(gap => /适用范围可能未取全/.test(gap)));
});
