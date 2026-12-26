import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, after } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { packageAccess } from '../scripts/package-access.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-43-'));
after(() => rmSync(base, { recursive: true, force: true }));
const hooks = join(base, 'hooks');
const reader = join(base, 'reader');
const w = join(base, 'workspace');
const k = join(base, 'knowledge');
const source = join(base, 'source');
for (const dir of [hooks, reader, w, k, source]) mkdirSync(dir);
for (const [zip, dest] of [[packageWorkspace(join(base, 'out-w')), w], [packageAccess(join(base, 'out-r')), reader]]) {
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', dest]);
}
function git(...args) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
  Object.assign(env, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
  return execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', ...args], { cwd: k, env, encoding: 'utf8' }).trim();
}
const moduleFrom = (dir, name) => import(pathToFileURL(join(dir, 'kit', name)).href);
const { assemble } = await moduleFrom(w, 'app/installation.mjs');
const { ledger } = await moduleFrom(w, 'publication/ledger.mjs');
const { activate, withdraw, restore, reading, key, publish, retry, resume } = await moduleFrom(w, 'publication/release.mjs');
const { dispatch } = await moduleFrom(reader, 'access/dispatch.mjs');
const { renderRecord } = await moduleFrom(w, 'knowledge/format.mjs');
const { connector, assemble: assemblePage } = await moduleFrom(reader, 'access/connector.mjs');
const workspaceApi = await moduleFrom(w, 'api/workspace.mjs');

git('init', '-q', '-b', 'main', '--template=' + hooks);
mkdirSync(join(k, 'kb'));
const knowledge = { id: 'k', root: k, ref: 'refs/heads/main' };
function register(root) {
  return assemble(root, { version: 'fixture' })(['init', '--apply', '--config-file', '-'], JSON.stringify({
    format: 1, sources: [{ id: 'source', kind: 'directory', root: source }], knowledge,
  })).workspace;
}
register(w);
function commit(value, unrelated = '初始') {
  const rows = [
    { id: 'A', type: 'Capability', name: '登记', evidence: [] },
    { id: 'B', type: 'Capability', name: '移交', evidence: [] },
    { id: 'R', type: 'BusinessRule', name: '核查', applies_to: ['A', 'B'], evidence: ['E'],
      claims: [{ id: 'rule', label: '检查', text: value, kind: 'implementation', scope: '窗口',
        depends_on: ['A'], effect: value, evidence: ['E'] }] },
    { id: 'E', type: 'Evidence', name: '材料', location: '登记项', version: 'source-1', evidence: [] },
    { id: 'C', type: 'Capability', name: unrelated, evidence: [] },
  ];
  for (const row of rows) writeFileSync(join(k, 'kb', row.id + '.md'), renderRecord(row));
  git('add', '--', '.');
  git('commit', '-qm', value + unrelated);
  return git('rev-parse', 'HEAD');
}
function fixture(mode, audience = mode, root = w) {
  const remote = new Map();
  const deliveries = [];
  const pending = [];
  let noReply = false;
  let delayed = false;
  let dropped = new Set();
  let authorized = true;
  const storage = page => mode === 'copy' ? page.digest : page.object;
  function install(delivery) {
    const docs = new Map();
    for (const part of delivery.pieces) {
      if (dropped.has(part.object)) continue;
      const id = storage(part);
      const list = docs.get(id) ?? [];
      list.push(part);
      docs.set(id, list);
    }
    for (const [id, pieces] of docs) remote.set(id, pieces);
  }
  const target = {
    id: 'platform', audience, mode,
    authorize: () => authorized,
    send(delivery) {
      deliveries.push(delivery);
      if (delayed) pending.push(delivery);
      else install(delivery);
      if (noReply) throw Error('response lost');
      return { id: delivery.id, status: 'accepted' };
    },
    fetch: page => remote.get(storage(page)) ?? [],
    search: (question, view) => view.pages.filter(page => page.name?.includes(question)).map(page => page.object),
  };
  const port = { ledger: ledger(root), target: alias => alias === 'shared' ? target : undefined };
  const run = args => assemble(root, { version: 'fixture', publication: port })(args);
  const push = (revision, ...rest) => run(['publish', '--target', 'shared', '--revision', revision, ...rest]);
  const verify = (manifest, ...rest) => run(['verify', '--target', 'shared', '--manifest', manifest, ...rest]);
  const finish = (manifest, group) => activate(port, 'shared', manifest, group);
  const ask = params => dispatch({ v: 1, requestId: 'one', target: 'shared', ...params }, reading(port, 'shared'));
  return { target, port, remote, deliveries, run, push, verify, finish, ask, install, pending,
    delay: value => delayed = value, drop: list => dropped = new Set(list), lose: value => noReply = value,
    authorize: value => authorized = value };
}
const first = commit('先检查');
const head = () => ({ ...knowledge, commit: git('rev-parse', 'HEAD') });
test('the packaged lifecycle previews from a supplied formal source without loading Git or the publication adapters', () => {
  const lifecycle = pathToFileURL(join(w, 'kit/publication/lifecycle.mjs')).href;
  execFileSync(process.execPath, ['--input-type=module', '-e', [
    "import assert from 'node:assert/strict';",
    "import { registerHooks } from 'node:module';",
    'registerHooks({ resolve(specifier, context, next) {',
    '  const result = next(specifier, context);',
    '  assert.doesNotMatch(result.url, /(?:^node:(?:fs|sqlite|child_process)$|\\/(?:adapters|api)\\/)/);',
    '  return result;',
    '} });',
    'const { publish } = await import(' + JSON.stringify(lifecycle) + ');',
    "const live = 'a'.repeat(40);",
    "const port = { target: () => ({ id: 'target', audience: 'reader', mode: 'copy', authorize: () => true }),",
    '  ledger: { read: () => ({ version: 0, versions: [], candidates: [], withdrawn: [], floor: {} }) } };',
    "const formal = { commit: 'b'.repeat(40), head: () => live, hasAncestor: (revision, tip) => revision === live && tip === live,",
    '  at(revision) {',
    '    assert.equal(revision, live);',
    "    return { reads: 1, affected() {}, projectionInput: () => ({ records: [{ id: 'A', type: 'Capability', name: '登记', evidence: [] }], stamps: new Map() }) };",
    '  } };',
    "const request = { target: 'target', preview: true, items: [] };",
    'const preview = publish(port, formal, request);',
    "assert.equal(preview.result, 'preview');",
    'assert.equal(preview.plan.revision, live);',
    "assert.deepEqual(preview.plan.groups.flatMap(group => group.objects), ['A']);",
    'assert.throws(() => publish(port, formal, { ...request, revision: formal.commit }),',
    "  { result: 'stale_input' });",
  ].join('\n')], { encoding: 'utf8', timeout: 30_000 });
});

test('candidate, readback and activation remain separate across processes and repeated intent', () => {
  const f = fixture('copy');
  const preview = f.push(first, '--preview');
  assert.equal(preview.result, 'preview');
  assert.equal(f.deliveries.length, 0);
  assert.throws(() => f.push('a'.repeat(40)), error => error.result === 'stale_input');
  f.authorize(false);
  assert.throws(() => f.push(first), error => error.result === 'out_of_scope');
  f.authorize(true);
  f.lose(true);
  const sent = f.push(first);
  assert.ok(sent.groups.every(row => row.status === 'unknown'));
  assert.equal(f.deliveries.length, sent.groups.length);
  assert.equal(f.push(first).manifest, sent.manifest);
  assert.equal(f.push(first, '--item', 'R/rule').manifest, sent.manifest);
  assert.equal(f.deliveries.length, sent.groups.length);
  const group = preview.plan.groups.find(row => row.objects.includes('A'));
  assert.ok(group.objects.includes('B'));
  assert.ok(group.objects.includes('E'));
  assert.equal(f.verify(sent.manifest, '--item', 'A').result, 'partial');
  assert.throws(() => f.finish(sent.manifest, group.id), error => error.result === 'stale_input');
  assert.equal(f.ask({ op: 'page', object: 'A', snapshot: sent.manifest }).status, 'version_mismatch');
  assert.equal(f.verify(sent.manifest).result, 'verified');
  const active = f.finish(sent.manifest, group.id);
  const result = f.ask({ op: 'page', object: 'A' });
  assert.equal(result.status, 'ok');
  assert.equal(result.snapshot, active.snapshot);
  assert.ok(result.items[0].content.includes('先检查'));
  assert.equal(f.ask({ op: 'evidence', ref: first + '/E', snapshot: active.snapshot }).status, 'ok');
  assert.equal(f.ask({ op: 'page', object: 'depends/A' }).items[0].used_by.length, 1);
  assert.equal(f.ask({ op: 'page', object: 'C' }).status, 'no_match');
  for (const entry of sent.groups.filter(row => row.group !== group.id)) f.finish(sent.manifest, entry.group);
  assert.equal(f.ask({ op: 'page', object: 'C' }).status, 'ok');
  assert.equal(f.ask({ op: 'page', object: 'A', snapshot: active.snapshot }).status, 'ok');
  assert.equal(f.port.ledger.read(key(f.target)).active.pages.length > 3, true);
});

test('a late overwrite can be repaired only from the newest recorded intent', () => {
  const f = fixture('replace', 'recovery');
  const begin = head().commit;
  const original = f.push(begin);
  f.verify(original.manifest);
  for (const row of original.groups) f.finish(original.manifest, row.group);
  const outdated = f.deliveries.find(row => row.pieces.some(part => part.object === 'A'));
  const changed = commit('新条件', '新标题');
  const current = f.push(changed, '--item', 'R/rule');
  f.verify(current.manifest);
  const group = current.groups[0].group;
  f.finish(current.manifest, group);
  const queued = { ...head(), commit: begin };
  const writes = f.deliveries.length;
  assert.throws(() => publish(f.port, queued, { target: 'shared', items: ['R'], revision: begin }),
    error => error.result === 'stale_input');
  const automatic = publish(f.port, queued, { target: 'shared', items: ['R'] });
  assert.equal(automatic.result, 'unchanged');
  assert.equal(f.deliveries.length, writes);
  f.install(outdated);
  assert.ok(!f.ask({ op: 'page', object: 'A' }).items.length);
  const count = f.deliveries.length;
  assert.equal(retry(f.port, head(), 'shared', current.manifest, group).result, 'unverified');
  assert.equal(f.deliveries.length, count);
  f.target.allowRetry = () => true;
  assert.equal(retry(f.port, head(), 'shared', current.manifest, group).result, 'recorded');
  assert.equal(f.ask({ op: 'page', object: 'A' }).items.length, 1);
  assert.throws(() => retry(f.port, head(), 'shared', original.manifest, outdated.group),
    error => error.result === 'stale_input');
  const back = publish(f.port, head(), { target: 'shared', revision: begin, items: ['R'] }, true);
  f.verify(back.manifest);
  for (const row of back.groups) f.finish(back.manifest, row.group);
  assert.throws(() => publish(f.port, head(), { target: 'shared', items: [] }), error => error.result === 'stale_input');
  assert.equal(resume(f.port, 'shared', begin).result, 'resumed');
  const again = publish(f.port, head(), { target: 'shared', items: [] });
  assert.ok(again.groups.length);
  f.verify(again.manifest);
  for (const row of again.groups) f.finish(again.manifest, row.group);
  const old = f.ask({ op: 'page', object: 'A' }).snapshot;
  withdraw(f.port, 'shared', ['R/rule']);
  const restored = commit('恢复条件', '新标题');
  restore(f.port, 'shared', restored, ['R/rule']);
  assert.throws(() => publish(f.port, head(), { target: 'shared', revision: changed, items: ['R'] }, true),
    error => error.result === 'stale_input');
  const proposal = f.push(restored);
  f.verify(proposal.manifest);
  for (const row of proposal.groups) f.finish(proposal.manifest, row.group);
  assert.ok(f.ask({ op: 'page', object: 'A' }).items[0].content.includes('恢复条件'));
  assert.equal(f.ask({ op: 'page', object: 'A', snapshot: old }).items.length, 0);
});

test('unrelated groups advance while a shared rule is incomplete', () => {
  const systems = ['copy', 'replace'].map(mode => fixture(mode, mode + '-separate'));
  const initial = commit('先检查', '这里有一份旧标题');
  for (const f of systems) {
    const sent = f.push(initial);
    f.verify(sent.manifest);
    for (const row of sent.groups) f.finish(sent.manifest, row.group);
  }
  const second = commit('补凭据', '新标题');
  for (const f of systems) {
    f.drop(['B']);
    const sent = f.push(second);
    const check = f.verify(sent.manifest);
    const good = check.groups.find(row => row.checked);
    const bad = check.groups.find(row => !row.checked);
    assert.ok(good && bad);
    f.finish(sent.manifest, good.group);
    assert.throws(() => f.finish(sent.manifest, bad.group), error => error.result === 'stale_input');
    assert.equal(f.ask({ op: 'page', object: 'C' }).items[0].content.includes('新标题'), true);
    for (const object of ['A', 'B']) {
      const page = f.ask({ op: 'page', object });
      if (f.target.mode === 'copy') assert.ok(page.items[0].content.includes('先检查'));
      else assert.ok(!page.items.some(row => row.content.includes('补凭据') || row.content.includes('先检查')));
    }
    f.drop([]);
    f.install(f.deliveries.find(row => row.group === bad.group && row.revision === second));
    f.verify(sent.manifest);
    const switched = f.finish(sent.manifest, bad.group);
    assert.ok(f.ask({ op: 'page', object: 'A' }).items[0].content.includes('补凭据'));
    withdraw(f.port, 'shared', ['R/rule']);
    const old = f.ask({ op: 'page', object: 'A', snapshot: switched.snapshot });
    assert.equal(old.status, 'partial');
    assert.equal(old.items.length, 0);
    assert.equal(f.ask({ op: 'evidence', ref: second + '/E', snapshot: switched.snapshot }).items.length, 0);
  }
});

test('deterministic interleavings preserve the five publication invariants', () => {
  const original = head().commit;
  const systems = ['copy', 'replace'].map(mode => fixture(mode, mode + '-random'));
  const latest = commit('逐项核实', '归档');

  for (const f of systems) {
    let seed = 20261224;
    const choose = size => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor(seed / 4294967296 * size);
    };
    const state = () => f.port.ledger.read(key(f.target));
    const evidence = id => f.ask({ op: 'page', object: id });
    const verifyCurrent = () => {
      const view = state().active;
      if (!view) return;
      const a = evidence('A'), b = evidence('B'), r = evidence('R');
      const found = [a, b, r].flatMap(result => result.items);
      const clauses = found.flatMap(page => page.clauses ?? []).filter(row => row.id === 'rule');
      assert.ok(new Set(clauses.map(row => row.text)).size <= 1);
      if (state().withdrawn.includes('R/rule')) {
        assert.equal(clauses.length, 0);
        assert.ok(!JSON.stringify(f.ask({ op: 'list' })).includes('先检查'));
      }
      for (const page of found) assert.equal(page.clauses?.length, 1);
      if (found.length) assert.equal(found.length, 3);
      if (a.status === 'ok') {
        assert.ok(a.items[0].content.includes('核查'));
        assert.equal(f.ask({ op: 'page', object: 'depends/A' }).items[0].used_by.length, 1);
      }
      if (view.pages.some(page => page.object === 'C')) {
        const c = evidence('C');
        assert.ok(c.items.length || c.status === 'partial' || c.status === 'version_mismatch');
      }
      if (!state().rollback && view.pages.some(page => page.object === 'A' && page.version === latest)) {
        assert.ok(!found.some(page => page.content.includes('补凭据')));
      }
    };
    const begin = publish(f.port, head(), { target: 'shared', revision: original, items: [] }, true);
    f.verify(begin.manifest);
    for (const row of begin.groups) f.finish(begin.manifest, row.group);
    resume(f.port, 'shared', original);
    let candidate = f.push(latest);
    const counts = Array(11).fill(0);
    const fill = () => {
      f.drop([]);
      const batches = new Set(candidate.groups.map(group => group.batch));
      for (const delivery of f.deliveries.filter(item => batches.has(item.id))) f.install(delivery);
    };
    const finish = () => {
      const result = f.verify(candidate.manifest);
      for (const row of result.groups) {
        const item = state().candidates.find(record => record.id === candidate.manifest).groups.find(group => group.group.id === row.group);
        if (row.checked && !item.promoted) f.finish(candidate.manifest, row.group);
      }
    };
    for (let step = 0; step < 320; step++) {
      const operation = choose(counts.length);
      counts[operation]++;
      if (operation === 0 || operation === 1) {
        const shared = f.deliveries.filter(item => item.pieces.some(part => part.object === 'A'));
        const batch = shared[choose(shared.length)];
        f.drop(operation === 0 ? ['B'] : []);
        f.install(batch);
      } else if (operation === 2) fill();
      else if (operation === 3) finish();
      else if (operation === 4) {
        const version = state().versions[choose(state().versions.length)];
        const old = f.ask({ op: 'page', object: 'A', snapshot: version.snapshot });
        if (old.items.length) assert.equal(old.snapshot, version.snapshot);
      } else if (operation === 5) {
        f.target.allowed = ['C'];
        assert.equal(evidence('A').items.length, 0);
        assert.ok(evidence('C').items.length || evidence('C').status === 'partial');
        f.target.allowed = undefined;
      } else if (operation === 6) {
        const active = f.ask({ op: 'list' });
        assert.ok(!active.items.some(row => row.object === 'E'));
      } else if (operation === 7) {
        const locked = state().active.snapshot;
        if (candidate.groups.some(row => f.deliveries.some(item => item.id === row.batch &&
          item.pieces.some(piece => piece.object === 'A')))) f.verify(candidate.manifest, '--item', 'A');
        assert.equal(state().active.snapshot, locked);
      } else if (operation === 8) {
        withdraw(f.port, 'shared', ['R/rule']);
        assert.equal(evidence('A').items.length, 0);
        restore(f.port, 'shared', latest, ['R/rule']);
        if (state().rollback) resume(f.port, 'shared', state().rollback);
        const restored = f.push(latest, '--item', 'R');
        if (restored.groups?.length) candidate = restored;
      } else if (operation === 9) {
        if (!state().floor['R/rule']) {
          const rollback = publish(f.port, head(), { target: 'shared', revision: original, items: ['R'] }, true);
          if (rollback.groups?.length) candidate = rollback;
          if (state().rollback) {
            assert.throws(() => f.push(latest), error => error.result === 'stale_input');
            resume(f.port, 'shared', original);
          }
        } else assert.throws(() => publish(f.port, head(), { target: 'shared', revision: original, items: ['R'] }, true),
          error => error.result === 'stale_input');
      } else {
        f.lose(true);
        f.drop(['B']);
        const next = f.push(latest, '--item', 'R');
        if (next.groups?.length) candidate = next;
        f.lose(false);
      }
      verifyCurrent();
    }
    assert.ok(counts.every(count => count > 0));
    const latestEntry = f.push(latest);
    if (latestEntry.groups?.length) candidate = latestEntry;
    fill();
    finish();
    f.drop([]);
    for (const item of f.deliveries.filter(row => row.revision === latest)) f.install(item);
    assert.ok(evidence('A').items[0].content.includes('逐项核实'));
    assert.equal(evidence('C').status, 'ok');
    withdraw(f.port, 'shared', ['R/rule']);
    for (const version of state().versions) {
      assert.equal(f.ask({ op: 'page', object: 'A', snapshot: version.snapshot }).items.length, 0);
    }
  }
});

test('a captured publication port cannot serve or change an old ledger after migration', () => {
  const original = join(base, 'migration-source');
  const dest = join(base, 'new');
  for (const root of [original, dest]) {
    mkdirSync(root);
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', join(base, 'out-w', 'kb-workspace.zip'), '-C', root]);
  }
  const id = register(original);
  const target = fixture('copy', 'migration', original);
  const sent = target.push(head().commit);
  target.verify(sent.manifest);
  for (const group of sent.groups) target.finish(sent.manifest, group.group);
  const existing = reading(target.port, 'shared');
  const query = { v: 1, requestId: 'test', target: 'shared', op: 'page', object: 'A' };
  assert.equal(dispatch(query, existing).status, 'ok');
  assemble(dest, { version: 'fixture' })(['migrate', '--from', original, '--workspace-id', id, '--stopped', '--apply']);
  assert.throws(() => withdraw(target.port, 'shared', ['R/rule']), error => error.result === 'stale_input');
  assert.equal(dispatch(query, existing).status, 'unavailable');
  const next = { ...target.port, ledger: ledger(dest) };
  const current = reading(next, 'shared');
  assert.equal(dispatch(query, current).status, 'ok');
  withdraw(next, 'shared', ['R/rule']);
  assert.equal(dispatch(query, current).items.length, 0);
  assert.equal(dispatch(query, existing).items.length, 0);
});

test('a confirmed rollback pauses automatic delivery even when unchanged or replayed', () => {
  const f = fixture('replace', 'hold');
  const start = commit('原始核对', '回退对照');
  const active = f.push(start);
  f.verify(active.manifest);
  for (const group of active.groups) f.finish(active.manifest, group.group);
  const next = commit('新核对', '回退对照');
  const auto = () => publish(f.port, head(), { target: 'shared', items: [] });
  const hold = () => publish(f.port, head(), { target: 'shared', items: [], revision: start }, true);
  const expectPaused = () => {
    const count = f.deliveries.length;
    assert.throws(auto, error => error.result === 'stale_input');
    assert.equal(f.deliveries.length, count);
    resume(f.port, 'shared', start);
  };
  assert.equal(hold().result, 'unchanged');
  expectPaused();
  assert.ok(auto().groups.length);
  const f2 = fixture('replace', 'replay-hold');
  const before = f2.push(next);
  f2.verify(before.manifest);
  for (const group of before.groups) f2.finish(before.manifest, group.group);
  const middle = commit('待启用', '回退对照');
  f2.push(middle);
  commit('已合入', '回退对照');
  const replay = () => publish(f2.port, head(), { target: 'shared', items: [], revision: middle }, true);
  const advance = () => publish(f2.port, head(), { target: 'shared', items: [] });
  const pending = replay();
  assert.equal(pending.result, 'recorded');
  resume(f2.port, 'shared', middle);
  const number = f2.deliveries.length;
  const repeated = replay();
  assert.equal(repeated.manifest, pending.manifest);
  assert.equal(repeated.replay, true);
  assert.equal(f2.deliveries.length, number);
  assert.throws(advance, error => error.result === 'stale_input');
  assert.equal(f2.deliveries.length, number);
  resume(f2.port, 'shared', middle);
  assert.ok(advance().groups.length);
});

test('withdrawal and restoration apply to each affected group, including historical manifests', () => {
  const f = fixture('copy', 'group-history');
  const deploy = (revision, ...items) => {
    const candidate = f.push(revision, ...items.flatMap(item => ['--item', item]));
    assert.equal(f.verify(candidate.manifest).result, 'verified');
    for (const group of candidate.groups) f.finish(candidate.manifest, group.group);
    return f.port.ledger.read(key(f.target)).active.snapshot;
  };
  const page = (object, snapshot) => f.ask({ op: 'page', object, snapshot });
  const before = deploy(commit('旧检查', '最早资料'));
  const both = deploy(commit('新检查', '设备资料'));
  withdraw(f.port, 'shared', ['R/rule']);
  assert.equal(page('C', both).items.length, 1);
  const rebuild = commit('恢复后的检查', '设备资料');
  restore(f.port, 'shared', rebuild, ['R/rule']);
  const afterRule = deploy(rebuild, 'R');
  assert.equal(page('A', afterRule).items.length, 1);
  assert.equal(page('A', afterRule).items[0].clauses[0].text, '恢复后的检查');
  withdraw(f.port, 'shared', ['C']);
  for (const snapshot of [undefined, afterRule]) {
    const result = page('A', snapshot);
    assert.equal(result.status, 'partial');
    assert.equal(result.items[0].clauses[0].text, '恢复后的检查');
    assert.equal(page('C', snapshot).items.length, 0);
  }
  const device = commit('恢复后的检查', '重新登记的设备');
  restore(f.port, 'shared', device, ['C']);
  const afterBoth = deploy(device, 'C');
  for (const snapshot of [undefined, afterBoth]) {
    assert.equal(page('A', snapshot).items.length, 1);
    assert.equal(page('C', snapshot).items.length, 1);
  }
  for (const snapshot of [before, both, afterRule]) {
    assert.equal(page('C', snapshot).items.length, 0);
    assert.equal(page('A', snapshot).items.length, snapshot === afterRule ? 1 : 0);
  }
  // Legacy ledgers cannot disambiguate why a manifest was blocked.
  f.port.ledger.update(key(f.target), state => { state.blocked = [before, both, afterRule]; });
  assert.equal(page('A', both).items.length, 0);
  assert.equal(page('C', afterRule).items.length, 0);
  assert.equal(page('A', afterBoth).items.length, 1);
  withdraw(f.port, 'shared', ['R/rule']);
  assert.equal(page('A', afterBoth).items.length, 0);
  assert.equal(page('C', afterBoth).items.length, 1);
});

test('an unrelated activation cannot restore a stopped or redacted rule', () => {
  for (const redacted of [false, true]) {
    const f = fixture('copy', 'partial-' + redacted);
    const firstRevision = commit('旧条件', '旧资料' + redacted);
    function finish(release) {
      const checked = f.verify(release.manifest);
      assert.equal(checked.result, 'verified');
      for (const item of release.groups) f.finish(release.manifest, item.group);
    }
    finish(f.push(firstRevision));
    withdraw(f.port, 'shared', ['R/rule']);
    if (redacted) finish(f.push(firstRevision, '--item', 'R'));
    const next = commit('恢复条款', '新资料' + redacted);
    restore(f.port, 'shared', next, ['R/rule']);
    f.drop(['B']);
    const candidate = f.push(next);
    const check = f.verify(candidate.manifest);
    const good = check.groups.find(group => group.checked);
    const bad = check.groups.find(group => !group.checked);
    assert.ok(good && bad);
    const { snapshot } = f.finish(candidate.manifest, good.group);
    for (const version of [undefined, snapshot]) {
      const page = f.ask({ op: 'page', object: 'A', snapshot: version });
      assert.equal(page.status, 'partial');
      assert.equal(page.items.length, redacted ? 1 : 0);
      assert.ok(!JSON.stringify(page).includes('旧条件'));
      assert.equal(f.ask({ op: 'page', object: 'depends/A', snapshot: version }).status, 'partial');
    }
    if (!redacted) assert.equal(f.run(['verify', '--target', 'shared', '--revision', firstRevision,
      '--item', 'A']).result, 'unverified');
    f.drop([]);
    f.install(f.deliveries.find(item => item.group === bad.group && item.revision === next));
    f.verify(candidate.manifest);
    f.finish(candidate.manifest, bad.group);
    assert.equal(f.ask({ op: 'page', object: 'A' }).status, 'ok');
  }
});

test('use relations and changed evidence affect their projected pages', () => {
  const f = fixture('copy', 'references');
  const base = commit('固定条件', '基线');
  const change = (id, record) => {
    writeFileSync(join(k, 'kb', id + '.md'), renderRecord(record));
    git('add', '--', '.');
    git('commit', '-qm', 'changed ' + id);
    return head().commit;
  };
  const push = revision => {
    const candidate = f.push(revision);
    const check = f.verify(candidate.manifest);
    assert.equal(check.result, 'verified');
    for (const group of candidate.groups) f.finish(candidate.manifest, group.group);
    return candidate;
  };
  const a = () => f.ask({ op: 'page', object: 'A' });
  push(base);
  const evidence = change('E', { id: 'E', type: 'Evidence', name: '材料', version: 'source-1', location: '新的定位', evidence: [] });
  const correction = push(evidence);
  assert.equal(correction.groups.length, 1);
  assert.deepEqual(f.deliveries.at(-1).pieces.map(row => row.object).filter((id, i, all) => all.indexOf(id) === i).sort(),
    ['A', 'B', 'E', 'R']);
  assert.ok(f.ask({ op: 'evidence', snapshot: a().snapshot, ref: evidence + '/E' }).items[0].content.includes('新的定位'));
  const usage = change('U', { id: 'U', name: '办理', type: 'Scenario', evidence: [],
    links: [{ id: 'relation', rel: 'uses', to: 'A', scope: '办理', kind: 'implementation', evidence: [] }] });
  push(usage);
  assert.ok(a().items[0].usage.some(row => row.use === 'U'));
  assert.equal(f.push(usage).result, 'unchanged');
  f.target.allowed = ['A', 'B', 'R', 'C', 'E'];
  push(usage);
  assert.equal(a().items[0].usage.length, 0);
  f.target.allowed = undefined;
  push(usage);
  withdraw(f.port, 'shared', ['U']);
  push(usage);
  assert.equal(a().items[0].usage.length, 0);
  assert.ok(!JSON.stringify(a()).includes('办理'));
});

test('pending ordinary requests cannot bypass rollback or stop unrelated repairs', () => {
  const f = fixture('replace', 'retry-and-rollback');
  const first = commit('原条件', '初始');
  const apply = candidate => {
    assert.equal(f.verify(candidate.manifest).result, 'verified');
    for (const row of candidate.groups) f.finish(candidate.manifest, row.group);
  };
  apply(f.push(first));
  const prior = f.deliveries.find(item => item.pieces.some(row => row.object === 'A'));
  const pending = commit('拟更新', '初始');
  const ordinary = f.push(pending);
  const pendingGroup = ordinary.groups[0].group;
  assert.equal(f.verify(ordinary.manifest).result,'verified');
  const stopped = publish(f.port, head(), { target: 'shared', revision: first, items: [] }, true);
  f.verify(stopped.manifest);
  assert.throws(() => f.finish(ordinary.manifest,pendingGroup), error => error.result === 'stale_input');
  assert.equal(f.verify(ordinary.manifest).result,'unverified');
  for (const group of stopped.groups) f.finish(stopped.manifest,group.group);
  resume(f.port,'shared',first);
  const latest = commit('更新', '初始');
  const rollback = publish(f.port, head(), { target: 'shared', revision: pending, items: ['R'] }, true);
  assert.throws(() => f.push(latest), error => error.result === 'stale_input');
  apply(rollback);
  resume(f.port, 'shared', pending);
  const current = f.push(latest, '--item', 'R');
  apply(current);
  withdraw(f.port, 'shared', ['C']);
  f.install(prior);
  f.target.allowRetry = () => true;
  assert.equal(retry(f.port, head(), 'shared', current.manifest, current.groups[0].group).result, 'recorded');
  assert.ok(f.ask({ op: 'page', object: 'A' }).items[0].content.includes('更新'));
  withdraw(f.port, 'shared', ['R/rule']);
  f.install(prior);
  assert.equal(retry(f.port, head(), 'shared', current.manifest, current.groups[0].group).result, 'unverified');
});

function actualReadback(f, query, coverage, proof) {
  const members = [];
  for (const expected of query.members) {
    const { object, revision: version, digest, parts: count } = expected;
    const result = assemblePage({ object, version, digest, count }, f.remote.get(digest) ?? []);
    if (!result.mismatch && !result.missing?.length) members.push(expected);
  }
  const { target, audience, candidate, baseline, group } = query;
  return { target, audience, candidate, baseline, group, members, removed: [], coverage, proof };
}
const exactCoverage = ['body', 'clauses', 'evidence', 'forward', 'reverse', 'directory'];

test('fixed audience readback commitments are verified independently of acceptance and search hints', () => {
  const revision = commit('检查签收联', '可独立读的资料');
  for (const commitment of ['independent', 'both']) {
    const f = fixture('copy', 'channels-' + commitment);
    const confirmation = { exact: [], search: [] };
    let coverage = exactCoverage.filter(item => item !== 'reverse');
    let searchReady = false;
    let foreign = false;
    const port = { ...f.port, ledger: workspaceApi.publicationLedger(w) };
    const run = workspaceApi.assemble(w, { version: 'fixture', publication: port });
    f.target.readback = {
      commitment,
      exact(request) {
        confirmation.exact.push(request);
        const actual = actualReadback(f, request, coverage, 'ordinary-exact');
        return foreign ? { ...actual, audience: 'another-reader' } : actual;
      },
      search(request) {
        confirmation.search.push(request);
        const actual = actualReadback(f, request, [], 'ordinary-search');
        return searchReady ? actual : { ...actual, members: [] };
      },
    };
    let ordinary = true;
    f.target.authorizeRead = request => ordinary && request.audience === f.target.audience;
    const sent = run(['publish', '--target', 'shared', '--revision', revision, '--item', 'R']);
    const group = sent.groups[0].group;
    const sender = workspaceApi.publicationReader(port, 'shared');
    const readA = snapshot => dispatch({ v: 1, requestId: 'proof', target: 'shared', op: 'page', object: 'A', snapshot }, sender);
    assert.equal(sent.groups[0].status, 'accepted');
    assert.equal(readA().items.length, 0);
    assert.throws(() => workspaceApi.activate(port, 'shared', sent.manifest, group), error => error.result === 'stale_input');
    const verify = () => run(['verify','--target','shared','--manifest',sent.manifest]);
    assert.equal(verify().result, 'unverified');
    coverage = exactCoverage;
    foreign = true;
    searchReady = true;
    assert.equal(verify().result, 'unverified');
    foreign = false;
    searchReady = false;
    const before = verify();
    assert.equal(before.groups[0].observation.exact, 'visible');
    assert.equal(before.groups[0].observation.search, 'unverified');
    assert.equal(before.result, commitment === 'independent' ? 'verified' : 'unverified');
    if (commitment === 'both') {
      searchReady = true;
      assert.equal(verify().result, 'verified');
      searchReady = false;
      assert.throws(() => workspaceApi.activate(port, 'shared', sent.manifest, group), error => error.result === 'stale_input');
      searchReady = true;
    }
    const { snapshot } = workspaceApi.activate(port, 'shared', sent.manifest, group);
    assert.equal(readA(snapshot).items.length, 1);
    const recorded = port.ledger.read(key(f.target)).candidates.find(item => item.id === sent.manifest).groups[0];
    assert.equal(recorded.observation.exactProof, 'ordinary-exact');
    ordinary = false;
    assert.equal(readA(snapshot).status, 'denied');
    assert.ok(confirmation.exact.every(query => query.audience === f.target.audience && !('pages' in query) && !('paths' in query)));
    assert.ok(confirmation.search.length > 0);
  }
});

test('exact change boundary reuses a mixed manifest and sends the same pending group once', () => {
  const f = fixture('copy', 'changes');
  const previous = commit('设备检查', '旧说明');
  const initial = f.push(previous);
  f.verify(initial.manifest);
  for (const row of initial.groups) f.finish(initial.manifest,row.group);
  const old = f.ask({ op: 'page', object: 'A' }).snapshot;
  const next = commit('设备检查', '新说明');
  const requests = [];
  f.port.changes = query => {
    requests.push(query);
    return { target: query.target, audience: query.audience, revision: query.revision,
      baseline: query.baseline, scope: query.scope, complete: true, pages: ['C'] };
  };
  const sends = f.deliveries.length;
  const direct = f.push(next, '--item', 'C');
  const sync = publish(f.port, head(), { target: 'shared', items: [] });
  assert.equal(sync.manifest, direct.manifest);
  assert.equal(f.deliveries.length, sends + 1);
  assert.deepEqual([...new Set(f.deliveries.at(-1).pieces.map(row => row.object))], ['C']);
  assert.ok(requests.every(query => query.baseline === old && query.current.some(page => page.object === 'A' && page.revision === previous)));
  assert.equal(f.verify(direct.manifest).result, 'verified');
  const switched = f.finish(direct.manifest, direct.groups[0].group).snapshot;
  const manifest = f.port.ledger.read(key(f.target), { candidates: 'none', manifests: { snapshot: switched } }).versions[0];
  assert.equal(manifest.pages.find(page => page.object === 'A').version, previous);
  assert.equal(manifest.pages.find(page => page.object === 'C').version, next);
  assert.match(f.ask({ op: 'page', object: 'C', snapshot: old }).items[0].content, /旧说明/);
  const db = new DatabaseSync(join(w,'.kb','publication.sqlite'), { readOnly: true });
  try {
    const statement = db.prepare('SELECT count(*) AS count FROM pub_member WHERE scope=? AND object=?');
    assert.equal(statement.get(key(f.target),'A').count,1);
    assert.equal(statement.get(key(f.target),'C').count,2);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='publication'").get(),undefined);
  } finally { db.close(); }
  const limited = fixture('copy', 'changes-other');
  limited.target.allowed = ['C'];
  const release = limited.push(next);
  limited.verify(release.manifest);
  for (const group of release.groups) limited.finish(release.manifest,group.group);
  assert.equal(limited.ask({ op: 'page', object: 'A', snapshot: switched }).status, 'version_mismatch');
  assert.equal(limited.ask({ op: 'page', object: 'A' }).items.length,0);
  assert.equal(f.ask({ op: 'page', object: 'A' }).items.length,1);
  const last = commit('设备采用双人检查', '新说明');
  f.port.changes = query => ({ ...query, complete: true, pages: [], baseline: 'unrelated-M' });
  assert.ok(f.push(last).groups.length);
});

test('a stopped workspace migrates the v1 publication table with its unknown delivery and original version', () => {
  const original = join(base,'v1-publication-source');
  const dest = join(base,'v1-publication-destination');
  for (const root of [original,dest]) {
    mkdirSync(root);
    execFileSync(join(process.env.SystemRoot,'System32','tar.exe'), ['-xf',join(base,'out-w','kb-workspace.zip'),'-C',root]);
  }
  const workspace = register(original);
  const staged = fixture('copy', 'old-table');
  const revision = commit('保留纸面依据', '旧导入');
  const active = staged.push(revision);
  staged.verify(active.manifest);
  for (const row of active.groups) staged.finish(active.manifest,row.group);
  const next = commit('待核实新依据', '旧导入');
  staged.lose(true);
  const pending = staged.push(next,'--item','R');
  const storage = key(staged.target);
  const serialized = JSON.stringify(staged.port.ledger.read(storage), (field, value) =>
    field === 'observation' || field === 'superseded' ? undefined : value);
  const oldFile = join(original,'.kb','publication.sqlite');
  const db = new DatabaseSync(oldFile);
  try {
    db.exec('CREATE TABLE publication (target TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.prepare('INSERT INTO publication VALUES (?,?)').run(storage,serialized);
  } finally { db.close(); }
  const sourceBytes = readFileSync(oldFile);
  const migration = workspaceApi.assemble(dest,{ version:'fixture' });
  const args = ['migrate','--from',original,'--workspace-id',workspace];
  assert.equal(migration(args).publicationFormat,1);
  assert.deepEqual(readFileSync(oldFile),sourceBytes);
  const legacy = { ...staged.port, ledger: ledger(original) };
  assert.equal(legacy.ledger.read(storage).active.snapshot,JSON.parse(serialized).active.snapshot);
  assert.throws(() => withdraw(legacy,'shared',['R/rule']), error => error.result === 'stale_input');
  assert.equal(migration([...args,'--stopped','--apply']).result,'migrated');
  assert.deepEqual(readFileSync(join(dest,'.kb','publication-v1.backup.sqlite')),sourceBytes);
  assert.deepEqual(readFileSync(oldFile),sourceBytes);
  assert.throws(() => legacy.ledger.read(storage), error => error.result === 'stale_input');
  const migrated = { ...staged.port, ledger: ledger(dest) };
  const old = migrated.ledger.read(storage);
  assert.equal(old.active.snapshot,JSON.parse(serialized).active.snapshot);
  const unresolved = old.candidates.find(candidate => candidate.id === pending.manifest).groups[0];
  assert.equal(unresolved.status,'unknown');
  assert.deepEqual(unresolved.attempts, [{ id: pending.groups[0].batch, status:'unknown' }]);
  const seen = [];
  staged.target.receipt = batch => { seen.push(batch); return { id: batch, status:'accepted', proof:'original-action' }; };
  const reconciled = workspaceApi.reconcile(migrated,'shared',pending.manifest,pending.groups[0].group);
  assert.equal(reconciled.result,'accepted');
  assert.deepEqual(seen,[pending.groups[0].batch]);
  const checked = migrated.ledger.read(storage).candidates.find(candidate => candidate.id === pending.manifest).groups[0];
  assert.equal(checked.attempts[0].proof,'original-action');
  assert.ok(!checked.checked);
  assert.equal(migrated.ledger.read(storage).active.snapshot,old.active.snapshot);
});

function oldPublicationState(rechecked, reordered) {
  const page = object => ({
    object, version: first, digest: object.toLowerCase().repeat(64), count: 1, refs: [first + '/' + object],
    evidence: [], includes: [object], semantic: 'meaning-' + object, group: object === 'C' ? 'independent' : 'shared-rule',
  });
  const pages = ['A', 'B', 'C'].map(page);
  const firstManifest = { target: 'old-platform', audience: 'old-audience', snapshot: 'first-M', pages, paths: [] };
  const active = reordered ? { ...firstManifest, snapshot: 'second-M', pages: [pages[2], pages[0], pages[1]] } : firstManifest;
  const group = { id: 'shared-rule', objects: ['A', 'B'], pages: pages.slice(0, 2), removed: [] };
  const plan = {
    target: firstManifest.target, audience: firstManifest.audience, revision: first, baseline: active.snapshot,
    scope: 'legacy-scope', groups: [group], omitted: [], rollback: false, key: 'old-plan', limited: false,
  };
  const item = {
    group, batch: 'current-batch', status: rechecked ? 'visible' : 'accepted',
    ...(rechecked ? { checked: false, reason: '实际读回未核实' } : {}),
    attempts: [
      { id: 'older-batch', status: 'unknown' },
      { id: 'current-batch', status: 'accepted', proof: 'platform-receipt' },
    ],
  };
  return {
    version: 9, active, versions: reordered ? [firstManifest, active] : [firstManifest],
    candidates: [{ id: 'old-candidate', plan, groups: [item] }], withdrawn: [], floor: { C: first },
    blocked: [{ snapshot: 'first-M', object: 'C' }], ...(reordered ? { rollback: first } : {}),
  };
}

function prepareOldPublication(name, state) {
  const original = join(base, 'old-publication-' + name);
  const dest = join(base, 'new-publication-' + name);
  for (const root of [original, dest]) {
    mkdirSync(root);
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'),
      ['-xf', join(base, 'out-w', 'kb-workspace.zip'), '-C', root]);
  }
  const workspace = register(original);
  const storage = key({ id: 'old-platform', audience: 'old-audience' });
  const file = join(original, '.kb', 'publication.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE publication (target TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.prepare('INSERT INTO publication VALUES (?,?)').run(storage, JSON.stringify(state));
  } finally { db.close(); }
  const migrate = workspaceApi.assemble(dest, { version: 'fixture' });
  return { original, dest, storage, file, bytes: readFileSync(file),
    apply: () => migrate(['migrate', '--from', original, '--workspace-id', workspace, '--stopped', '--apply']) };
}

test('v1 publication migration preserves recheck status and reordered manifests', () => {
  for (const [name, rechecked, reordered] of [['recheck', true, false], ['reordered', false, true]]) {
    const state = oldPublicationState(rechecked, reordered);
    const source = prepareOldPublication(name, state);
    assert.equal(source.apply().result, 'migrated');
    assert.deepEqual(readFileSync(source.file), source.bytes);
    assert.deepEqual(readFileSync(join(source.dest, '.kb', 'publication-v1.backup.sqlite')), source.bytes);
    const imported = ledger(source.dest);
    const actual = imported.read(source.storage);
    assert.equal(actual.active.snapshot, state.active.snapshot);
    const ordered = view => [...view.pages].sort((a,b) => a.object.localeCompare(b.object));
    assert.deepEqual(actual.versions.map(view => [view.snapshot, ordered(view)]),
      state.versions.map(view => [view.snapshot, ordered(view)]));
    assert.deepEqual(actual.blocked, state.blocked);
    assert.deepEqual(actual.floor, state.floor);
    assert.equal(actual.rollback, state.rollback);
    const item = actual.candidates[0].groups[0];
    assert.deepEqual(item.attempts, state.candidates[0].groups[0].attempts);
    assert.equal(item.batch, 'current-batch');
    assert.equal(item.status, 'accepted');
    if (rechecked) {
      assert.equal(item.checked, false);
      assert.equal(item.reason, '实际读回未核实');
      const target = { id: 'old-platform', audience: 'old-audience', mode: 'copy', authorize: () => true };
      assert.throws(() => activate({ ledger: imported, target: () => target }, 'shared', 'old-candidate', 'shared-rule'),
        error => error.result === 'stale_input');
    }
  }
});

test('v1 publication migration still rejects modified digests, missing batches and changed recovery floors', t => {
  for (const field of ['digest', 'batch', 'floor']) {
    const source = prepareOldPublication('corrupt-' + field, oldPublicationState(true, true));
    const prepare = DatabaseSync.prototype.prepare;
    let touched = false;
    const hook = t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
      const statement = prepare.call(this, sql);
      if (field === 'digest' && sql.startsWith('INSERT INTO pub_member VALUES')) {
        return { run(scope, object, step, slot, raw) {
          if (object !== 'A') return statement.run(scope, object, step, slot, raw);
          touched = true;
          return statement.run(scope, object, step, slot, JSON.stringify({ ...JSON.parse(raw), digest: 'f'.repeat(64) }));
        } };
      }
      if (field === 'batch' && sql.includes('INSERT INTO pub_attempt VALUES')) {
        return { run(scope, batch, raw) {
          if (batch !== 'older-batch') return statement.run(scope, batch, raw);
          touched = true;
        } };
      }
      if (field === 'floor' && sql.includes('INSERT INTO pub_constraint VALUES')) {
        return { run(scope, kind, snapshot, member, value, ordinal) {
          if (kind !== 'floor') return statement.run(scope, kind, snapshot, member, value, ordinal);
          touched = true;
          return statement.run(scope, kind, snapshot, member, 'f'.repeat(40), ordinal);
        } };
      }
      return statement;
    });
    try {
      assert.throws(source.apply, error => error.result === 'stale_input' && /发布台账格式不兼容/.test(error.message));
    } finally { hook.mock.restore(); }
    assert.equal(touched, true, field);
    assert.deepEqual(readFileSync(source.file), source.bytes);
    assert.equal(existsSync(join(source.original, '.kb', 'migrated.json')), false);
    assert.equal(existsSync(join(source.dest, '.kb')), false);
  }
});

test('widening a complete change hint preserves dependencies and agrees with a clean publication plan', t => {
  const stock = { id:'object.stock',type:'Object',name:'设备库存',evidence:[] };
  const check = { id:'rule.stock',type:'BusinessRule',name:'库存盘点',evidence:[],
    claims:[{ id:'check',kind:'implementation',text:'复核库存',depends_on:[stock.id],evidence:[] }] };
  for (const row of [stock,check]) writeFileSync(join(k,'kb',row.id + '.md'),renderRecord(row));
  const f = fixture('copy','widened-changes');
  const previous = commit('库存状态','旧说明');
  const initial = f.push(previous);
  assert.equal(f.verify(initial.manifest).result,'verified');
  for (const row of initial.groups) f.finish(initial.manifest,row.group);
  const page = () => f.port.ledger.read(key(f.target)).active.pages.find(row => row.object === stock.id);
  const original = page();
  assert.ok(original.links.includes(check.id));

  const next = commit('库存状态','新说明');
  const request = { target:'shared',revision:next,items:[],preview:true };
  const clean = publish({ ...f.port,ledger:{ ...f.port.ledger,formal:undefined } },head(),request).plan;
  assert.deepEqual(clean.groups.flatMap(group => group.objects),['C']);
  f.port.changes = query => ({ ...query,complete:true,pages:['C',stock.id] });
  const widened = publish(f.port,head(),request).plan;
  assert.deepEqual(widened.groups,clean.groups);
  assert.equal(widened.projection,clean.projection);
  const sent = f.push(next);
  assert.equal(f.verify(sent.manifest).result,'verified');
  for (const row of sent.groups) f.finish(sent.manifest,row.group);
  assert.deepEqual(page().links,original.links);
  assert.equal(page().digest,original.digest);
  t.diagnostic('The external hint also named object.stock, but the clean and incremental deliveries changed only C.');
});

test('partition publication requires explicit approval decisions and both sides of priority references', t => {
  const f = fixture('copy','partition-approval');
  const cap = { id:'cap.partition-policy',type:'Capability',name:'分区审批',evidence:[] };
  const proof = { id:'proof.partition-policy',type:'Evidence',name:'批准记录',location:'登记区',version:'1',evidence:[] };
  const window = { scope:'窗口',from:'2026-01-01',until:'open' };
  const decision = (id, overrides = {}) => ({ id,type:'Decision',name:id,evidence:[proof.id],status:'approved',
    authority:'设备管理负责人',...window,...overrides });
  const primary = decision('decision.partition-primary');
  const secondary = decision('decision.partition-secondary');
  const priority = decision('decision.partition-priority',{ authorizes:['rule.partition-policy/local-priority'] });
  const fallback = { id:'rule.partition-fallback',type:'BusinessRule',name:'备用规则',controls:cap.id,
    evidence:[proof.id],claims:[{ id:'fallback',rev:1,label:'备用',kind:'implementation',text:'等候',effect:'保持等待',evidence:[proof.id] }] };
  const order = decision('decision.partition-order',{ over:'rule.partition-policy/required@2',
    under:'rule.partition-fallback/fallback@1',when:{ always:true } });
  const rule = (authority,withPriority = false) => ({
    id:'rule.partition-policy',type:'BusinessRule',name:'审批要求',controls:cap.id,
    event:'复核',stage:'提交',stateless:'每次独立复核',evidence:[proof.id],
    approval:{ ...window,authority:primary.id },
    claims:[
      { id:'required',rev:2,label:'提交',kind:'requirement',text:'按审批决定提交',effect:'提交',scope:window.scope,
        evidence:[proof.id],...(authority ? { approval:{ ...window,authority } } : {}) },
      { id:'local',rev:1,label:'现状',kind:'implementation',text:'现有处理',effect:'暂缓',evidence:[proof.id],
        approval:{ ...window,authority:'' } },
    ],
    ...(withPriority ? { precedence:[{ id:'local-priority',over:'required@2',under:['local@1'],
      authority:priority.id,when:'intersection',evidence:[proof.id],slots:['returns'] }] } : {}),
  });
  function write(...rows) {
    for (const row of rows) writeFileSync(join(k,'kb',row.id + '.md'),renderRecord(row));
    git('add','--','.');
    git('commit','-qm','partition approval fixture');
    return head().commit;
  }
  const register = (...rows) => {
    f.target.partition = rows.map(row => ({ object:row.id,path:'kb/' + row.id + '.md' }));
  };
  const active = () => f.port.ledger.read(key(f.target)).active;
  function refuse(revision) {
    const prior = active()?.snapshot;
    const sent = f.deliveries.length;
    assert.throws(() => f.push(revision), error => error.result === 'unavailable' && /审批或优先/.test(error.message));
    assert.equal(active()?.snapshot,prior);
    assert.equal(f.deliveries.length,sent);
  }
  function deploy(channel, revision) {
    const sent = channel.push(revision);
    assert.equal(channel.verify(sent.manifest).result,'verified');
    for (const { group } of sent.groups) channel.finish(sent.manifest,group);
    return channel.ask({ op:'page',object:'rule.partition-policy' }).items[0].clauses.find(row => row.id === 'required');
  }

  const first = write(cap,proof,primary,secondary,priority,fallback,rule());
  register(cap,proof,rule());
  refuse(first);
  register(cap,proof,rule(),primary);
  assert.equal(deploy(f,first).effective.authority,primary.id);

  const second = write(rule(secondary.id));
  refuse(second);
  register(cap,proof,rule(),primary,secondary);
  assert.equal(deploy(f,second).effective.authority,secondary.id);

  const third = write(rule(secondary.id,true));
  refuse(third);
  register(cap,proof,rule(),primary,secondary,priority);
  const local = deploy(f,third).priorities.find(edge => edge.id === 'rule.partition-policy/local-priority');
  assert.equal(local.verified,true);

  const fourth = write(order);
  register(cap,proof,rule(),primary,secondary,priority,order);
  refuse(fourth);
  register(cap,proof,rule(),primary,secondary,priority,order,fallback);
  const scoped = deploy(f,fourth);
  const full = deploy(fixture('copy','partition-approval-full'),fourth);
  assert.equal(scoped.effective.authority,secondary.id);
  assert.equal(scoped.priorities.find(edge => edge.id === order.id).verified,true);
  assert.deepEqual(scoped.effective,full.effective);
  assert.deepEqual(scoped.priorities,full.priorities);
  t.diagnostic('Checked missing page-level and clause-level approvals, an explicit priority authority and a cross-page target; accepted local shorthand and compared to full publication.');
});
