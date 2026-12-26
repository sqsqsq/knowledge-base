import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { packageAccess } from '../scripts/package-access.mjs';
import { suite, render } from './fixtures/consume.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-adapter-'));
after(() => rmSync(base, { recursive: true, force: true }));
const w = join(base, '工作 根');
const reader = join(base, '读取 根');
const source = join(base, '原始 输入');
for (const dir of [w, reader, source]) mkdirSync(dir);
for (const [zip, root] of [[packageWorkspace(join(base, 'w')), w], [packageAccess(join(base, 'a')), reader]]) {
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', root]);
}

const moduleFrom = (root, path) => import(pathToFileURL(join(root, 'kit', path)).href);
const workspaceApi = await moduleFrom(w, 'api/workspace.mjs');
const accessApi = await moduleFrom(reader, 'api/access.mjs');
const workspaceAccessApi = await moduleFrom(w, 'api/access.mjs');
const { assemble } = workspaceApi;

test('public capabilities agree with the package and negotiate only supported versions', async () => {
  for (const [api, directory, metadata] of [
    [workspaceApi, w, 'kit/version.json'], [accessApi, reader, 'release.json'],
  ]) {
    const info = JSON.parse(readFileSync(join(directory, metadata), 'utf8'));
    for (const [name, value] of Object.entries(api.capabilities)) assert.deepEqual(info[name], value);
    assert.deepEqual(api.negotiate({ apiVersion: 1 }), { status: 'ok', capabilities: api.capabilities });
    assert.equal(api.negotiate({ apiVersion: 2 }).status, 'unsupported');
  }
  assert.deepEqual(workspaceAccessApi.capabilities, accessApi.capabilities);
  assert.equal(workspaceApi.negotiate({ workspaceFormat: 1, migration: 'single-writer/1' }).status, 'ok');
  assert.equal(workspaceApi.negotiate({ workspaceFormat: 2 }).status, 'unsupported');
  assert.equal(accessApi.negotiate({ v: 1, providerV: 1, consume: 'kb.consume/1' }).status, 'ok');
  assert.equal(accessApi.negotiate({ providerV: 2, consume: 'kb.consume/2' }).status, 'ok');
  for (const versions of [{ v: 2 }, { providerV: 3 }, { consume: 'kb.consume/3' }]) {
    assert.equal(accessApi.negotiate(versions).status, 'unsupported');
  }
  const call = accessApi.assemble(() => assert.fail('unsupported protocol must not request provider data'));
  for (const v of [2, 'kb.consume/2', 'kb.consume/3']) {
    assert.equal(call({ v, requestId: 'unsupported', target: 'shared', op: 'list' }).status, 'invalid_request');
  }
  assert.equal(call({ v: 'kb.consume/2', requestId: 'unbound', target: 'shared', op: 'prepare',
    goal: '本次需要核对哪些规则', scope: [], changes: [] }).status, 'unsupported');
  const legacy = await moduleFrom(w, 'app/installation.mjs');
  assert.equal(legacy.assemble, assemble);
  for (const [path, name] of [
    ['access/connector.mjs', 'connector'], ['access/provider.mjs', 'project'],
    ['access/dispatch.mjs', 'dispatch'], ['access/reader.mjs', 'query'],
  ]) assert.equal((await moduleFrom(reader, path))[name], accessApi[name]);
  for (const folder of [w, reader]) for (const [name, exported] of [
    ['prepare', 'prepare'], ['verify', 'verify'], ['handoff', 'compare'],
  ]) assert.equal((await moduleFrom(folder, 'access/' + name + '.mjs'))[exported],
    (await moduleFrom(folder, 'app/consumption/legacy/' + name + '.mjs'))[exported]);
});

test('a static private parser only sees approved inputs and participates in normal review', () => {
  writeFileSync(join(source, 'entry.flow'), 'route export\nreturn WAIT\nunknown target');
  writeFileSync(join(source, 'unavailable.flow'), 'private content');
  const seen = [];
  const ports = {
    version: 'fixture-1',
    source: ({ id }) => id === '流程' ? { version: 's1', paths: ['entry.flow'], limits: ['部分来源受限'] } : undefined,
    facts({ text, source, path, snapshot, processing }) {
      seen.push({ path, snapshot, processing, source });
      const [entry, result] = text.split('\n');
      const span = line => ({ line, end: line, column: 1 });
      return { procedures: [{ ...span(1), name: entry.split(' ')[1], params: [],
        body: [{ ...span(2), kind: 'return', text: result, value: { kind: 'literal', text: result, value: result.split(' ')[1] } }] }],
        gaps: [{ ...span(3), why: '动态目标未核实' }] };
    },
    mapping({ inventory, evidence }) {
      const exit = inventory.find(row => row.kind === 'exit');
      return [{ subject: '任务', text: exit.returns, scope: '流程', kind: 'observation', evidence: [evidence[0].id] }];
    },
    guidance({ evidence }) {
      return [{ text: '核对重复调用', evidence: [evidence[0].id] }];
    },
  };
  const call = assemble(w, ports);
  call(['init', '--config-file', '-', '--apply'], JSON.stringify({
    format: 1, sources: [{ id: '流程', kind: 'directory', root: source }],
  }));
  const args = ['build', '--source', '流程', '--goal-file', '-'];
  const task = call(args, '调用结果是什么？');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].snapshot, task.sources[0].version);
  assert.equal(task.inventory.find(row => row.kind === 'exit').returns, 'WAIT');
  assert.ok(task.gaps.some(gap => gap.includes('动态目标')));
  assert.equal(task.items[0].advice.claims[0].text, 'WAIT');
  assert.equal(task.items[0].advice.guidance[0].text, '核对重复调用');
  const { item, input } = call(['resume', task.task, '--item', task.items[0].item]).next;
  const submitted = call(['submit', task.task, '--item', item, '--file', '-'], JSON.stringify({
    task: task.task, workspace: task.workspace, item, revision: 0, input, claims: task.items[0].advice.claims,
  }));
  assert.equal(submitted.revision, 1);
  assert.equal(call(['review', task.task]).reviewed.find(row => row.item === item).revision, 1);
  assert.throws(() => call(['read', task.task, '--item', item, '--source', '流程', '--path', 'unavailable.flow']),
    error => error.result === 'out_of_scope');
  const bad = assemble(w, { ...ports, version: 'fixture-2', mapping: () => [{ kind: 'requirement' }] });
  assert.ok(bad(args, '用户问题').items[0].advice.limitation);
  assert.ok(bad(['resume', task.task]).gaps.includes('处理版本已变化'));
  const changed = assemble(w, { ...ports, source: () => ({ version: 's2', paths: [] }) });
  assert.throws(() => changed(['resume', task.task]), error => error.result === 'out_of_scope');
  assert.deepEqual(changed(args, '用户问题').inventory, []);
  const revoked = assemble(w, { ...ports, source: () => undefined });
  assert.throws(() => revoked(args, '用户问题'), error => error.result === 'out_of_scope');
  assert.throws(() => revoked(['resume', task.task]), error => error.result === 'out_of_scope');
  writeFileSync(join(w, 'kb.sources.json'), JSON.stringify({ format: 1, version: 'issued',
    sources: [{ id: '流程', version: 's1', paths: ['entry.flow'] }] }));
  const restricted = assemble(w, { version: 'fixture', facts: ports.facts, guidance: ports.guidance });
  const guided = restricted(args, '用户问题');
  assert.equal(guided.items[0].advice.guidance[0].text, '核对重复调用');
  assert.ok(!JSON.stringify(guided).includes('unavailable.flow'));
  const empty = assemble(w, { version: 'fixture', facts: ports.facts, guidance: ports.guidance, mapping: () => [] });
  assert.equal(empty(args, '用户问题').items[0].advice.guidance.length, 1);
  assert.throws(() => call([...args, '--plugin', 'source.js'], '外部程序'));
});

test('the same installed reader handles complete, partial and mixed-version platform records', async () => {
  const { connector, dispatch, project } = accessApi;
  const rows = [
    { id: 'item', name: '登记', type: 'Capability', evidence: ['proof'],
      scenarios: [{ id: 'internal', name: '页内用途', uses: 'item', evidence: ['usageproof'] }] },
    { id: 'usageproof', name: '用途依据', type: 'Evidence', evidence: [], location: '材料二' },
    { id: 'proof', name: '证明', type: 'Evidence', evidence: [], location: '材料一' },
    { id: 'use', name: '入场', type: 'Scenario', evidence: ['proof'],
      links: [{ id: 'edge', rel: 'uses', to: 'item', evidence: ['proof'] }] },
    { id: 'rule', name: '核对', type: 'BusinessRule', controls: 'item', applies_to: 'use', evidence: ['proof'],
      stateless: '每次核对', claims: [{ id: 'one', text: '进入前核对', kind: 'implementation',
        scope: '入场', depends_on: ['item'], evidence: ['proof'], effect: '登记' }] },
  ];
  const options = { target: 'k', audience: 'reader', snapshot: 'M1', version: 'K1' };
  const { manifest, pieces } = project(rows, options);
  const extra = project([{ id: 'other', name: '旧章', type: 'Observation', evidence: [] }], { ...options, version: 'K0' });
  manifest.pages.push(...extra.manifest.pages);
  pieces.push(...extra.pieces);
  const part = pieces.find(row => row.object === 'item');
  const parts = pieces.filter(row => row.object === 'item');
  const fetched = [];
  let override;
  let visible = manifest;
  let binding;
  const provider = connector({
    audience: 'reader',
    binding: (target, id) => target === 'k' && id === binding?.task ? binding : undefined,
    manifest: (target, snapshot) => target !== 'k' ? 'denied' : snapshot && snapshot !== visible.snapshot ?
      'version_mismatch' : visible,
    search: question => question === '无直接命中' ? [] : ['item', 'item', 'other'],
    fetch: page => {
      fetched.push(page.object);
      return page.object === 'item' && override ? override : pieces.filter(row => row.object === page.object).reverse();
    },
  });
  const request = { v: 1, target: 'k', requestId: 'q', snapshot: 'M1' };
  const call = accessApi.assemble(provider);
  const query = params => call({ ...request, ...params });
  const found = query({ op: 'context', question: '登记' });
  assert.equal(found.status, 'ok');
  assert.ok(found.items.some(row => row.object === 'other'));
  assert.equal(fetched.filter(id => id === 'item').length, 1);
  assert.ok(found.items.find(row => row.object === 'item').content.includes('进入前核对'));
  assert.equal(query({ op: 'evidence', ref: 'K1/proof' }).status, 'ok');
  assert.equal(query({ op: 'evidence', ref: 'K1/usageproof' }).status, 'ok');
  assert.equal(query({ op: 'evidence', ref: 'K0/other' }).status, 'ok');
  assert.equal(query({ op: 'evidence', ref: 'M1/proof' }).status, 'version_mismatch');
  assert.equal(query({ op: 'list', snapshot: 'old' }).status, 'version_mismatch');
  assert.equal(query({ op: 'list', target: 'other' }).status, 'denied');
  visible = { ...manifest, audience: 'elsewhere' };
  assert.equal(query({ op: 'list' }).status, 'denied');
  visible = manifest;
  override = [part];
  const incomplete = query({ op: 'page', object: 'item' });
  assert.equal(incomplete.status, 'partial');
  assert.ok(incomplete.gaps[0].includes('缺第 2 片'));
  assert.equal(incomplete.items[0].clauses, undefined);
  override = [part, { ...part, version: 'old' }];
  assert.equal(query({ op: 'page', object: 'item' }).status, 'version_mismatch');
  override = [...parts, { ...part, content: '冲突' }];
  assert.equal(query({ op: 'page', object: 'item' }).status, 'version_mismatch');
  override = [...parts, part, { ...part, version: 'old' }];
  assert.equal(query({ op: 'page', object: 'item' }).status, 'ok');
  override = undefined;
  const input = { ...request, v: 'kb.consume/1', op: 'prepare', goal: '登记', scope: [],
    changes: [{ kind: '入口', item: 'new', from: '无', to: '新增', joins: [] }] };
  const high = call(input);
  assert.equal(high.snapshot, 'M1');
  assert.ok(high.findings.some(row => row.rule?.ref === 'K1/rule/one'));
  const trimmed = project(rows, { ...options, allowed: rows.map(row => row.id) });
  trimmed.manifest.limited = true;
  visible = trimmed.manifest;
  const scoped = dispatch(input, provider);
  assert.equal(scoped.status, 'partial');
  assert.ok(scoped.findings.some(row => row.use === 'use'));
  assert.ok(scoped.findings.some(row => row.rule?.ref === 'K1/rule/one'));
  assert.ok(scoped.next);
  visible = manifest;
  const installed = assemble(w, { version: 'fixture-1', provider });
  assert.deepEqual(installed(['ask', '--request-file', '-'], JSON.stringify(input)), high);
  const old = project(rows, { ...options, version: 'K0' });
  const put = (pack, object) => {
    const page = pack.manifest.pages.find(row => row.object === object);
    const pos = visible.pages.findIndex(row => row.object === object);
    if (pos < 0) visible.pages.push(page);
    else visible.pages[pos] = page;
    pieces.push(...pack.pieces.filter(row => row.object === object));
  };
  put(old, 'item');
  // The two proofs are independently retrievable even when the source content is identical.
  for (const ref of ['proof', 'usageproof']) {
    const page = old.manifest.pages.find(row => row.object === ref);
    const id = 'old-' + ref;
    visible.pages.push({ ...page, object: id });
    pieces.push(...old.pieces.filter(row => row.object === ref).map(row => ({ ...row, object: id })));
  }
  const host = suite(body => dispatch(body, provider), input);
  host.prepare();
  host.choose(['use', 'internal'].map(use => ({ use, state: '包含', reason: '当前用途', owner: '产品' })));
  const registration = host.register();
  assert.equal(registration.rules.length, 1);
  binding = { task: 'job', at: '2026-01-01', registration, acceptance: [], activation: [] };
  const statement = { ref: registration.rules[0].ref, condition: { premises: [], stateless: '每次核对' },
    effect: '登记', result: '登记', disposition: 'use', reason: '已选用途' };
  const content = render(registration, [statement]);
  const actual = { revision: 'R1', purpose: '草稿', content };
  for (const [op, stage] of [['verify', 'input'], ['verify', 'artifact'], ['receive', undefined]]) {
    const q = { ...input, op, ...(stage ? { stage } : {}), scope: registration.scope, task: 'job', registration, actual };
    const response = dispatch(q, provider);
    assert.equal(response.check.result, 'accepted');
    assert.equal(response.check.usable, true);
    assert.deepEqual(JSON.parse(JSON.stringify(installed(['ask', '--request-file', '-'], JSON.stringify(q)))),
      JSON.parse(JSON.stringify(response)));
    visible = { ...manifest, limited: true };
    const incomplete = dispatch({ ...q, actual: { ...actual, content: render({ ...registration, rules: [] }, []) } }, provider);
    assert.equal(incomplete.check.usable, false);
    assert.equal(incomplete.check.lost[0].where, 'rule/one');
    visible = manifest;
  }
  assert.equal(dispatch({ ...input, task: 'unknown' }, provider).status, 'denied');
  const standalone = rows.filter(row => row.id !== 'use').map(row => row.id === 'rule' ? { ...row, applies_to: 'internal' } : row);
  const projected = project(standalone, options);
  const previous = project(standalone, { ...options, version: 'K0' });
  visible = projected.manifest;
  pieces.splice(0, pieces.length, ...projected.pieces);
  put(previous, 'item');
  for (const ref of ['proof', 'usageproof']) {
    const page = previous.manifest.pages.find(row => row.object === ref);
    const id = 'old-' + ref;
    visible.pages.push({ ...page, object: id });
    pieces.push(...previous.pieces.filter(row => row.object === ref).map(row => ({ ...row, object: id })));
  }
  const direct = { ...input, goal: '无直接命中', scope: registration.scope.filter(row => row.use === 'internal'),
    changes: [{ item: 'item', kind: '字段', from: '原值', to: '新值' }] };
  const zero = suite(body => dispatch(body.op === 'prepare' ? body : { ...body, task: 'job' }, provider), direct);
  zero.prepare();
  const numbered = zero.register();
  binding.registration = numbered;
  assert.deepEqual(numbered.rules.map(row => row.ref), ['K0/rule/one']);
  const actualText = render(numbered, [{ ...statement, ref: numbered.rules[0].ref }]);
  for (const result of [
    zero.verify('input', numbered, actualText, 'i1'),
    zero.verify('artifact', numbered, actualText, 'a1'),
    zero.receive(numbered, actualText, 'r1'),
  ]) assert.equal(result.check.result, 'accepted', JSON.stringify(result.check));
  const proof = pieces.find(piece => piece.object === 'old-proof');
  const oldProof = visible.pages.find(page => page.object === 'old-proof');
  const modified = { ...proof, content: proof.content + '不同依据' };
  modified.digest = (await import('node:crypto')).createHash('sha256').update(modified.content).digest('hex');
  oldProof.digest = modified.digest;
  pieces.push(modified);
  assert.equal(zero.prepare().status, 'version_mismatch');
  oldProof.digest = proof.digest;
  const pos = visible.pages.indexOf(oldProof);
  visible.pages.splice(pos, 1);
  assert.equal(zero.prepare().status, 'version_mismatch');
  visible.pages.splice(pos, 0, oldProof);
  const requestWithPath = { ...input, path: 'other' };
  assert.equal(dispatch(requestWithPath, provider).status, 'invalid_request');
  const changed = structuredClone(standalone);
  changed.find(row => row.id === 'rule').claims[0].effect = '不同结果';
  put(project(changed, { ...options, version: 'K0' }), 'item');
  assert.equal(zero.prepare().status, 'version_mismatch');
  const restricted = project(rows, { ...options, allowed: ['item', 'proof', 'usageproof'] });
  visible = restricted.manifest;
  assert.equal(query({ op: 'page', object: 'item' }).status, 'version_mismatch');
  assert.equal(query({ op: 'context', question: '登记' }).status, 'partial');
  pieces.splice(0, pieces.length, ...restricted.pieces);
  const limited = query({ op: 'context', question: '登记' });
  assert.equal(limited.status, 'partial');
  assert.ok(!JSON.stringify(limited).includes('进入前核对'));
  assert.equal(query({ op: 'evidence', ref: 'K1/rule/one' }).status, 'partial');
  const hidden = dispatch({ ...input, scope: registration.scope, registration, op: 'receive', actual }, provider);
  assert.equal(hidden.status, 'partial');
  assert.equal(hidden.check.usable, false);
  assert.ok(!JSON.stringify(hidden).includes('进入前核对'));
  assert.ok(!JSON.stringify(hidden).includes('K1/rule/one'));
  const absent = connector({ manifest: () => undefined });
  assert.equal(dispatch({ ...request, op: 'list' }, absent).status, 'unavailable');
});
