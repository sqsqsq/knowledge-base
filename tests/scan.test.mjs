import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-23-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(base);
const cwd = join(base, '业务 目录');
const hooks = join(base, 'hooks');
mkdirSync(cwd);
mkdirSync(hooks);

function git(root, ...args) {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name) && !name.startsWith('GIT_CONFIG_')) delete env[name];
  execFileSync('git.exe', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + hooks, ...args], { cwd: root, env });
}

function setup(name, input, directories, supplied) {
  const root = join(base, name);
  const w = join(root, '知识 根');
  mkdirSync(w, { recursive: true });
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', w]);
  if (input) cpSync(input, join(root, 'inputs'), { recursive: true });
  const sources = supplied ?? directories.map(([id, kind, folder]) => {
    const path = join(root, 'inputs', folder);
    if (kind === 'git') {
      git(path, 'init', '-q', '-b', 'main', '--template=' + hooks);
      git(path, 'add', '--', '.');
      git(path, 'commit', '-qm', 'fixture');
    }
    return { id, kind, root: '../inputs/' + folder };
  });
  const run = (args, body, code = 0) => {
    const command = [join(w, 'kb.cmd'), ...args, '--json'].map(token => '"' + token + '"').join(' ');
    const call = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
      cwd, input: body, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(call.error);
    assert.equal(call.status, code, call.stdout + call.stderr);
    return JSON.parse(call.stdout);
  };
  run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources }));
  const build = (goal, selected = sources) => run(
    ['build', ...selected.flatMap(source => ['--source', source.id]), '--goal-file', '-'], goal,
  );
  return { root, w, run, build, sources };
}

test('large fixed members support bounded excerpts and expose a changed directory revision', () => {
  const { root, run, build } = setup('原文范围', 'examples/office/inputs', [['制度', 'directory', '.']]);
  const path = 'large.txt';
  const file = join(root, 'inputs', path);
  const body = 'first\r\nsecond\r\n' + 'x'.repeat(2 * 1024 * 1024) + '\r\nlast\r\n';
  writeFileSync(file, body);
  const task = build('按范围读取原文');
  const args = ['read', task.task, '--item', task.next.item, '--source', '制度', '--path', path];
  assert.equal(run(args, undefined, 5).result, 'unavailable');
  const receipt = run([...args, '--lines', '1-2']);
  assert.equal(receipt.content, 'first\nsecond');
  assert.deepEqual(receipt.coverage, { totalLines: 4, remaining: ['3-4'] });
  assert.equal(run(['read', task.task, '--item', task.next.item, '--evidence', receipt.evidence]).version, receipt.version);
  assert.equal(run([...args, '--lines', '3-3'], undefined, 5).result, 'unavailable');
  writeFileSync(file, body.replace('last', 'changed'));
  assert.equal(run([...args, '--lines', '1-2'], undefined, 4).result, 'stale_input');
});

test('task review can page the same contents through the launcher and the managed API', async () => {
  const { root, w, run, build } = setup('分段评审', 'examples/office/inputs', [['制度', 'directory', '.']]);
  const task = build('检查分页并集');
  const original = run(['review', task.task]);
  const summary = run(['review', task.task, '--summary']);
  assert.equal(summary.review.sections.find(section => section.section === '/facts').total, original.facts.length);
  const args = ['review', task.task, '--section', '/facts', '--page-size', '2'];
  const values = [];
  let page = run(args);
  const first = page.review;
  for (;;) {
    values.push(...page.review.records.map(record => record.value));
    if (!page.review.nextCursor) break;
    page = run([...args, '--cursor', page.review.nextCursor]);
  }
  assert.deepEqual(values, original.facts);
  const { assemble } = await import(pathToFileURL(join(w, 'kit/api/workspace.mjs')).href);
  const call = assemble(w, { version: 'review-fixture' });
  const managed = call(args).review;
  assert.deepEqual(managed.records, first.records);
  assert.deepEqual(call([...args, '--cursor', managed.nextCursor]).review.records.map(record => record.value), values.slice(2, 4));
  const path = original.ranges[0].path;
  assert.ok(existsSync(join(root, 'inputs', path)));
  run(['read', task.task, '--item', task.next.item, '--source', '制度', '--path', path]);
  assert.equal(run([...args, '--cursor', first.nextCursor], undefined, 4).result, 'stale_input');
});

test('stored review pages recheck directory file access and fixed contents before every page', () => {
  const { root, run, build } = setup('分段读权', 'examples/office/inputs', [['材料', 'directory', '.']]);
  const path = join(root, 'inputs', 'a.js');
  writeFileSync(path, 'function pageSecret(ok) { if (ok) return "one"; return "two"; }\n');
  const task = build('检查分页期间的权限变化');
  const sections = ['/facts', '/locations', '/ranges'].map(section => {
    const args = ['review', task.task, '--section', section, '--page-size', '1'];
    const page = run(args).review;
    assert.ok(page.nextCursor);
    return { args, page, resume: [...args, '--cursor', page.nextCursor] };
  });
  const sid = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { encoding: 'utf8' }).trim();
  const acl = (...mode) => execFileSync('icacls.exe', [path, ...mode], { stdio: 'pipe' });
  acl('/deny', '*' + sid + ':(RD)');
  try {
    for (const { args, resume } of sections) {
      assert.equal(run(args, undefined, 3).result, 'out_of_scope');
      assert.equal(run(resume, undefined, 3).result, 'out_of_scope');
    }
    assert.equal(run(['review', task.task, '--section', '/facts/0'], undefined, 3).result, 'out_of_scope');
  } finally {
    acl('/remove:d', '*' + sid);
  }
  const { args, page, resume } = sections[0];
  assert.notEqual(run(resume).review.records[0].key, page.records[0].key);
  const oldBinding = createHash('sha256').update(JSON.stringify(['kb.review-scan/1', page.revision, '/facts', 1])).digest('hex');
  const legacy = [oldBinding, ...page.nextCursor.split('.').slice(1)].join('.');
  assert.match(run([...args, '--cursor', legacy], undefined, 4).gaps[0], /第一页/);
  writeFileSync(path, 'function pageSecret() { return "new value"; }\n');
  for (const { args, resume } of sections) {
    assert.equal(run(args, undefined, 4).result, 'stale_input');
    assert.equal(run(resume, undefined, 4).result, 'stale_input');
  }
  const newer = build('按新版本重新清点');
  assert.equal(run(['review', newer.task, '--section', '/facts']).result, 'ok');
});

test('oversize task status preserves blocking gaps and the bounded reverse query remains usable', () => {
  const { root, run, build, sources } = setup('特大任务回执', 'examples/office/inputs', [['材料', 'directory', '.']]);
  const k = join(root, 'K');
  mkdirSync(k);
  git(k, 'init', '-q', '-b', 'main', '--template=' + hooks);
  git(k, 'commit', '--allow-empty', '-qm', 'pinned formal version');
  run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources,
    knowledge: { id: 'formal', root: '../K', ref: 'refs/heads/main' } }));
  for (let index = 0; index < 16; index++) {
    writeFileSync(join(root, 'inputs', `long-${index}.md`), '# 原文\n\n' + 'x'.repeat(180_000) + index);
  }
  writeFileSync(join(root, 'inputs', 'call.js'), 'function save() { return "ok"; }\nfunction intake() { return save(); }\n');
  const task = build('核对大任务的真实状态\n' + 'g'.repeat(4 * 1024 * 1024));
  assert.equal(task.limited, true);
  const query = run(['resume', task.task, '--uses', 'save']);
  assert.equal(query.limited, true);
  assert.equal(query.query.members.length, 1);
  assert.equal(query.query.members[0].path, 'call.js');
  const page = run(['resume', task.task, '--uses', 'save', '--section', '/query/members']);
  assert.deepEqual(page.review.records.map(record => record.value), query.query.members);
  git(k, 'commit', '--allow-empty', '-qm', 'advance formal version');
  const status = run(['status', task.task]);
  assert.equal(status.limited, true);
  assert.equal(status.blocked, true);
  assert.equal(status.next, null);
  assert.ok(status.gaps.includes('知识基线已变化'));
  assert.match(status.recovery, /build/);
  assert.equal(run(['resume', task.task]).result, 'paused');
  const reopened = build('使用当前知识基线');
  assert.equal(run(['status', reopened.task]).blocked, undefined);
});

test('a generated member and a failed Python file leave healthy files and task entry points usable', () => {
  const { root, w, run, build } = setup('成员隔离', 'examples/office/inputs', [['材料', 'directory', '.']]);
  const input = join(root, 'inputs');
  const earlier = build('原有任务');
  const conditions = Array.from({ length: 8 }, (_, index) => `if (flag === ${index}) { side(${index}); }`).join('\n');
  writeFileSync(join(input, 'big.js'), `// Data generated from test inputs.\nfunction generated(flag) {\n${conditions}\nreturn '${'a'.repeat(100_000)}';\n}`);
  writeFileSync(join(input, 'bad.py'), 'def invalid_text():\n    return "\\ud800"\n');
  writeFileSync(join(input, 'good.py'), 'def good():\n    return "visible"\n');
  const current = build('坏件旁仍可找到正常出口');
  assert.equal(current.result, 'waiting_for_analysis');
  assert.ok(current.ranges.some(row => row.path === 'big.js' && row.raw === 'generated'));
  assert.ok(current.inventory.some(row => row.kind === 'gap' && row.path === 'big.js'));
  assert.ok(current.inventory.some(row => row.kind === 'exit' && row.path === 'good.py' && row.returns.includes('visible')));
  assert.deepEqual(run(['doctor']).tasks.map(row => row.task), [earlier.task, current.task]);
  assert.equal(run(['status', current.task]).result, 'ok');

  const db = new DatabaseSync(join(w, '.kb/tasks.sqlite'));
  try {
    const chunk = db.prepare('SELECT rowid,data FROM scan_chunks WHERE task=? ORDER BY ordinal LIMIT 1').get(earlier.task);
    const nested = '['.repeat(9000) + '0' + ']'.repeat(9000);
    const legacy = chunk.data.replace('"inventory":[{', '"inventory":[{"output":' + nested + ',');
    assert.notEqual(legacy, chunk.data);
    db.prepare('UPDATE scan_chunks SET data=? WHERE rowid=?').run(legacy, chunk.rowid);
  } finally {
    db.close();
  }
  assert.equal(run(['status', earlier.task]).limited, true);
  assert.deepEqual(run(['doctor']).tasks.map(row => row.task), [earlier.task, current.task]);
});

test('pinned source syntax retains both callers, guards, effects and unresolved links', () => {
  const { run, build, root } = setup('调用', 'examples/enrollment/inputs', [
    ['端一', 'git', 'portal'], ['端二', 'git', 'service'], ['文档', 'directory', 'notes'],
  ]);
  const task = build('只用于保存的假设是否成立？');
  writeFileSync(join(root, 'inputs/portal/actions.mjs'), 'throw Error("worktree")');
  const view = run(['resume', task.task]);
  const { inventory, facts, locations, items } = view;
  assert.ok(items.length > 1);
  const use = inventory.filter(row => row.kind === 'use' && row.uses === 'bind');
  assert.deepEqual(use.map(row => row.entry).sort(), ['open', 'save']);
  assert.ok(use.some(row => row.result.includes('saved.id')));
  const reverse = run(['resume', task.task, '--uses', 'bind']);
  assert.equal(reverse.query.members.length, 2);
  assert.equal(run(['resume', task.task, '--uses', '未见目标']).query.members.length, 0);
  const exits = inventory.filter(row => row.kind === 'exit' && row.entry.endsWith('/enroll'));
  assert.deepEqual(exits.map(row => row.returns), ['BINDING_REQUIRED', 'OPEN', 'PENDING']);
  assert.deepEqual(exits[0].did, []);
  const rejected = items.find(item => item.question.includes('BINDING_REQUIRED'));
  assert.ok(!inventory.some(row => row.kind === 'message' && rejected.rows.includes(row.id)));
  assert.ok(exits[2].did.some(effect => effect.includes('grant.requested.v1')));
  assert.ok(facts.some(row => row.op === 'guard' && row.test.includes('REUSABLE')));
  assert.ok(inventory.some(row => row.kind === 'state' && row.values.includes('NONE') && row.values.includes('PENDING')));
  assert.ok(inventory.some(row => row.kind === 'event' && row.conditions.length));
  assert.ok(inventory.some(row => row.kind === 'message' && row.way === '发送' && row.keys.includes('caseId')));
  const response = inventory.find(row => row.kind === 'message' && row.name === 'grant.decided' && row.way === '接收');
  assert.deepEqual(response.keys.sort(), ['caseId', 'decision']);
  assert.deepEqual(response.correlation, ['caseId']);
  assert.ok(response.matches.length >= 1);
  assert.ok(inventory.some(row => row.kind === 'gap' && row.why.includes('接线')));
  const proof = locations.find(row => row.id === use[0].evidence[0]);
  const fragment = run(['read', task.task, '--item', task.next.item, '--evidence', proof.id]);
  assert.match(fragment.content, /request/);
  assert.equal(fragment.version, proof.version);
  const plain = run(['read', task.task, '--item', task.next.item, '--source', proof.source, '--path', proof.path,
    '--independent']);
  const byRead = {
    workspace: task.workspace, task: task.task, item: task.next.item, revision: plain.revision, input: plain.input,
    claims: [], inventory: [{ id: 'independent', by: 'read', kind: 'use', entry: 'save', uses: 'bind',
      result: '直接返回', plan: '暂不整理', evidence: [plain.evidence] }],
  };
  run(['submit', task.task, '--item', task.next.item, '--file', '-'], JSON.stringify(byRead));
  const comparison = run(['resume', task.task]).comparison;
  assert.ok(comparison.matched.includes(use.find(row => row.entry === 'save').id));
  assert.ok(comparison.onlyScan.includes(use.find(row => row.entry === 'open').id));
  assert.deepEqual(comparison.onlyRead, []);
  const back = run(['resume', task.task, '--uses', 'bind']);
  assert.ok(back.query.members.some(row => row.plan === '暂不整理'));
  assert.ok(back.query.members.some(row => row.entry === 'open'));
  assert.equal(run(['resume', task.task]).inventory.length, inventory.length);
  const changed = { ...byRead, revision: back.next.revision, input: back.next.input,
    inventory: [{ ...byRead.inventory[0], result: '不同的结果' }] };
  run(['submit', task.task, '--item', task.next.item, '--file', '-'], JSON.stringify(changed));
  assert.ok(run(['resume', task.task]).comparison.changed.includes(use.find(row => row.entry === 'save').id));
  const portal = join(root, 'inputs/portal');
  const client = join(portal, 'actions.mjs');
  const original = run(['read', task.task, '--item', task.next.item, '--source', '端一', '--path', 'actions.mjs']);
  writeFileSync(client, original.content.replace('caseId: message.caseId, decision: choice', 'archived_state: choice'));
  git(portal, 'commit', '-qam', 'change payload');
  const mismatched = build('核对异步处理');
  const sent = mismatched.inventory.find(row => row.kind === 'message' && row.name === 'grant.decided' && row.way === '发送');
  assert.deepEqual(sent.keys, ['archived_state']);
  assert.deepEqual(sent.matches, []);
  assert.equal(mismatched.inventory.find(row => row.kind === 'message' && row.name === 'grant.decided' && row.way === '接收').matches.length, 0);
});

test('a named predecessor reopens an empty query and preserves old observations', () => {
  const { root, run, build, sources } = setup('增量', 'examples/enrollment/inputs', [
    ['端一', 'git', 'portal'], ['端二', 'git', 'service'], ['文档', 'directory', 'notes'],
  ]);
  const goal = '哪些入口会用到这项操作？';
  const original = build(goal);
  const asked = run(['resume', original.task, '--uses', 'addRecord']);
  assert.deepEqual(asked.query.members, []);
  const save = original.items.find(item => item.rows.includes(original.inventory.find(row => row.kind === 'use' && row.entry === 'save').id));
  assert.equal(run(['resume', original.task, '--item', save.item, '--uses', 'bind']).query.members.length, 2);
  const args = ['build', '--previous', original.task, ...sources.flatMap(source => ['--source', source.id]), '--goal-file', '-'];
  writeFileSync(join(root, 'inputs/notes/new.md'), '# 备忘\n\n资料仍待核实。\n');
  const interim = run(args, goal);
  assert.equal(interim.incremental.queries[0].after.length, 0);
  const local = interim.incremental.queries.find(row => row.uses === 'bind');
  assert.equal(local.after.length, 2);
  assert.equal(local.currentItem, save.item);
  const portal = join(root, 'inputs/portal');
  writeFileSync(join(portal, 'caller.mjs'), [
    "export function submitNew(value, request) { return request('addRecord', { value }) }",
    "export function register(link, request) { return request('bind', {link}) }",
  ].join('\n'));
  git(portal, 'mv', 'actions.mjs', 'renamed.mjs');
  git(portal, 'add', '--', '.');
  git(portal, 'commit', '-qm', 'new user');
  const service = join(root, 'inputs/service');
  const script = join(service, 'operations.py');
  writeFileSync(script, readFileSync(script, 'utf8').replace("policy_result == 'REUSABLE'", "policy_result == 'APPROVED'"));
  git(service, 'add', '--', '.');
  git(service, 'commit', '-qm', 'updated condition');
  args[2] = interim.task;
  const updated = run(args, goal);
  assert.equal(updated.incremental.previous, interim.task);
  assert.equal(updated.incremental.queries.length, 2);
  assert.equal(updated.incremental.queries[0].before.length, 0);
  assert.equal(updated.incremental.queries[0].after.length, 1);
  assert.equal(updated.incremental.queries.find(row => row.uses === 'bind').after.length, 3);
  assert.equal(updated.next.revision, 0);
  assert.ok(updated.incremental.reused.length);
  assert.ok(updated.incremental.work.some(row => row.before.returns === 'OPEN' && row.reasons.includes('条件或后果变化')));
  assert.ok(updated.incremental.work.some(row => row.before.returns === 'RESTORED' && row.after.returns === 'RESTORED'));
  assert.ok(updated.incremental.work.some(row => row.reasons.includes('证据位置变化')));
  assert.ok(updated.incremental.work.some(row => row.reasons.includes('调用方变化')));
  assert.equal(run(['resume', original.task]).observations[0].query.members.length, 0);
  const clean = setup('干净', null, [], sources.map(source => ({ ...source, root: join(root, 'inputs', source.root.split('/').at(-1)) })));
  const reference = clean.build(goal);
  const observations = task => {
    const proofs = new Map(task.locations.map(({ id, ...row }) => [id, row]));
    const normalize = rows => rows.map(row => ({ ...row, evidence: row.evidence.map(id => proofs.get(id)) }));
    return { facts: normalize(task.facts), inventory: normalize(task.inventory), gaps: task.gaps, ranges: task.ranges,
      questions: task.items.map(row => row.question), holes: task.checks.grid.holes,
      unresolved: normalize(task.checks.exits.unresolved), missing: task.checks.exits.missing, sources: task.sources };
  };
  const observed = observations(updated);
  const expected = observations(reference);
  for (const name of Object.keys(observed)) assert.deepEqual(observed[name], expected[name], name);
  assert.equal(run(['status', updated.task]).incremental.previous, interim.task);
  assert.equal(run(['build', '--source', '端一', '--previous', reference.task, '--goal-file', '-'], goal, 2).result, 'invalid_arguments');
});

test('a changed document and a new proposal are checked against a fresh workspace', () => {
  const { root, run, build } = setup('重查制度', 'examples/office/inputs', [['制度', 'directory', '.']]);
  const goal = '核对领用条件';
  const before = build(goal);
  const source = join(root, 'inputs');
  const path = join(source, 'handbook.md');
  writeFileSync(path, readFileSync(path, 'utf8').replace('资格', '新资格'));
  writeFileSync(join(source, 'draft.md'), '# 提案\n\n建议取消核验。\n');
  const updated = run(['build', '--source', '制度', '--previous', before.task, '--goal-file', '-'], goal);
  const clean = setup('重建制度', null, [], [{ id: '制度', kind: 'directory', root: source }]).build(goal);
  assert.ok(updated.incremental.work.some(row => row.reasons.includes('条件或后果变化')));
  assert.ok(updated.incremental.reused.includes('制度/memo.md'));
  assert.ok(updated.inventory.some(row => row.path === 'draft.md' && row.status === 'proposal'));
  assert.deepEqual(updated.inventory.map(row => [row.id, row.returns, row.status]), clean.inventory.map(row => [row.id, row.returns, row.status]));
  assert.equal(run(['resume', before.task]).result, 'paused');
});

test('a new subscriber changes the old sender link while its evidence stays intact', async () => {
  const { root, w, run, build } = setup('订阅', 'examples/enrollment/inputs', [['端', 'git', 'service']]);
  const service = join(root, 'inputs/service');
  const goal = '读取消息依赖';
  const before = build(goal);
  const sender = task => task.inventory.find(row => row.kind === 'message' && row.way === '发送');
  assert.deepEqual(sender(before).matches, []);
  const old = before.items.find(row => row.rows.includes(sender(before).id));
  writeFileSync(join(service, 'handler.mjs'), "export function process(message) { if(message.type === 'grant.requested.v1') return message.caseId }");
  git(service, 'add', '--', '.');
  git(service, 'commit', '-qm', 'subscriber');
  const next = run(['build', '--source', '端', '--previous', before.task, '--goal-file', '-'], goal);
  assert.equal(sender(next).matches.length, 1);
  assert.ok(next.incremental.work.find(row => row.previous === old.item).reasons.includes('连接成员变化'));
  const proof = task => task.locations.find(row => row.id === sender(task).evidence[0]);
  assert.equal(proof(next).digest, proof(before).digest);
  assert.notEqual(proof(next).id, proof(before).id);
  assert.equal(next.ranges.find(row => row.path === 'operations.py').status, before.ranges[0].status);
  assert.ok(next.gaps.some(text => text.includes('接线')));
  const clean = setup('重建订阅', null, [], [{ id: '端', kind: 'git', root: service }]).build(goal);
  assert.deepEqual(sender(next).matches, sender(clean).matches);
  assert.deepEqual(next.gaps, clean.gaps);
  const { incremental } = await import(pathToFileURL(join(w, 'kit/investigation/incremental.mjs')).href);
  const { storedEvidence } = await import(pathToFileURL(join(w, 'kit/knowledge/merge.mjs')).href);
  const official = storedEvidence(proof(before));
  const page = { id: 'R', name: '消息', type: 'BusinessRule', evidence: [], claims: [
    { id: 'send', text: '等待订阅', evidence: [official.id] }, { id: 'save', text: '保留记录', evidence: [] },
  ] };
  const pages = [{ record: official }, { record: page }];
  const task = summary => ({ ...summary, item: summary.next.item, knowledge: { commit: 'V1' },
    scan: summary, sources: [{ id: '端', files: { 'operations.py': 'v1' } }] });
  const history = { task: task(before), submissions: [], observations: [] };
  const artifacts = [{ id: 'a', owner: '质量', state: 'active', refs: ['V1/R/send'] }];
  const connected = incremental([history], task(next), [], pages, pages, artifacts, []);
  assert.equal(connected.feedback[0].result, '待复核');
  const shortened = { ...page, claims: page.claims.slice(1) };
  const removal = incremental([history], task(before), [], pages, [{ record: official }, { record: shortened }], artifacts, []);
  assert.equal(removal.feedback[0].result, '待复核');
  assert.ok(removal.affected.includes('R/send'));
  const closed = { ...artifacts[0], resolution: { owner: '质量', reason: '已核实', basis: '第一次凭据' } };
  const after = (prior, current, oldPages, newPages, items) =>
    incremental([{ ...history, task: prior }], current, [], oldPages, newPages, items, []);
  const fixed = after({ ...task(before), incremental: removal }, task(before), pages, pages, [closed]);
  assert.equal(fixed.feedback[0].result, '已处置');
  const reopened = after({ ...task(before), incremental: fixed }, task(before), pages, [{ record: shortened }], [closed]);
  assert.equal(reopened.feedback[0].result, '待复核');
  for (const entries of [[], [closed]]) {
    assert.equal(after({ ...task(before), incremental: reopened }, task(before), pages, pages, entries).feedback[0].result, '待复核');
  }
  const newDecision = { ...closed, resolution: { ...closed.resolution, basis: '第二次凭据' } };
  assert.equal(after({ ...task(before), incremental: reopened }, task(before), pages, pages, [newDecision]).feedback[0].result, '已处置');
  const intermediate = structuredClone(task(before));
  for (const location of intermediate.scan.locations) location.version = 'B';
  intermediate.sources[0].files['notes.md'] = 'v1';
  const first = after(task(before), intermediate, pages, pages, artifacts);
  assert.equal(first.feedback[0].result, '没发现影响');
  const second = after({ ...intermediate, incremental: first }, task(next), pages, pages, artifacts);
  assert.deepEqual(second.affected, connected.affected);
  const query = { id: 'lookup', query: { uses: 'grant.requested', members: [] } };
  const original = { ...history, observations: [query], submissions: [{
    revision: 1, raw: '{}', dependencies: [query, proof(before)],
  }] };
  const prior = incremental([original], intermediate, [], pages, pages, artifacts, []);
  assert.ok(prior.queries[0].basis.length);
  const arriving = structuredClone(intermediate);
  arriving.scan.inventory.push({ id: 'new', kind: 'message', name: 'grant.requested', way: '接收', evidence: [] });
  const queried = after({ ...intermediate, incremental: prior }, arriving, pages, pages, artifacts);
  assert.equal(queried.feedback[0].result, '待复核');
});

test('document-only input keeps original clauses, proposal status and independent differences', () => {
  const { run, build, root } = setup('制度', 'examples/office/inputs', [['制度', 'directory', '.']]);
  const task = build('自助办理是否可以免核资格？');
  const independent = run(['resume', task.task, '--independent']);
  assert.ok(!independent.inventory && !independent.facts && !independent.candidate);
  assert.ok(independent.sources[0].paths.includes('handbook.md'));
  const item = task.next.item;
  const read = run(['read', task.task, '--item', item, '--source', '制度', '--path', 'handbook.md', '--lines', '3-3', '--independent']);
  assert.equal(read.next.evidence, undefined);
  const submission = {
    workspace: task.workspace, task: task.task, item, revision: read.revision, input: read.input,
    claims: [], inventory: [{ id: 'one', by: 'read', kind: 'exit', entry: '窗口', clause: '资格检查',
      returns: read.content, did: [], evidence: [read.evidence] }],
  };
  run(['submit', task.task, '--item', item, '--file', '-'], JSON.stringify(submission));
  const view = run(['resume', task.task]);
  assert.equal(view.candidate.inventory[0].by, 'read');
  const clauses = view.inventory.filter(item => item.kind === 'exit' && item.clause);
  assert.ok(clauses.some(row => row.returns.includes('自助柜') && row.status === 'current'));
  assert.ok(clauses.some(row => row.returns.includes('取消') && row.status === 'proposal'));
  assert.ok(view.comparison.onlyScan.length && view.comparison.onlyRead.length);
  const path = join(root, 'inputs/memo.md');
  writeFileSync(path, '# 讨论\n\n尚未决定是否允许例外。\n');
  const changed = build('接续核查');
  assert.ok(changed.inventory.some(row => row.returns?.includes('允许例外')));
  assert.ok(!changed.inventory.some(row => row.returns?.includes('取消')));
});

test('new names, early exits, changed values, missing endpoints and unsupported regions remain observable', () => {
  const { run, build, root } = setup('变体', 'examples/office/inputs', [['来源', 'directory', '.']]);
  const folder = join(root, 'inputs');
  const script = join(folder, 'client.js');
  writeFileSync(script, "throw Error('must not run');\nexport function visit(x, call) { if (x !== 'ok') return 'skip'; return call('go', {x}) }\n");
  writeFileSync(join(folder, 'bad.py'), 'def broken(:\n');
  writeFileSync(join(folder, 'huge.js'), Buffer.alloc(3 * 1024 * 1024, 32));
  const task = build('查找调用');
  assert.ok(task.inventory.some(item => item.kind === 'exit' && item.returns === 'skip'));
  assert.ok(task.inventory.some(item => item.kind === 'use' && item.uses === 'go'));
  assert.ok(task.inventory.some(item => item.kind === 'gap' && item.where.includes('bad.py')));
  assert.ok(task.inventory.some(item => item.kind === 'gap' && item.where.includes('huge.js')));
  assert.ok(task.inventory.some(item => item.kind === 'gap' && item.why.includes('未匹配')));
  assert.deepEqual(run(['resume', task.task, '--uses', 'new_operation']).query.members, []);
  writeFileSync(join(folder, 'later.js'), "export function run(send, id) { return send('new_operation', { id }) }");
  const resumed = run(['resume', task.task]);
  assert.equal(resumed.result, 'paused');
  assert.match(resumed.gaps.join(' '), /反查范围成员已变化/);
  writeFileSync(script, readFileSync(script, 'utf8').replace('visit', 'enter').replace('ok', 'new'));
  const changed = build('查找调用');
  assert.ok(changed.facts.some(item => item.test?.includes('new')));
  assert.ok(changed.inventory.some(item => item.kind === 'entry' && item.name === 'enter'));
  assert.ok(!existsSync(join(folder, '.kb')));
  assert.equal(run(['resume', task.task]).result, 'paused');
});

test('a shared function name does not merge local evidence or promote a proposal', () => {
  const { run, build, root } = setup('同名', 'examples/office/inputs', [['来源', 'directory', '.']]);
  const folder = join(root, 'inputs');
  for (const [name, operation] of [['a', 'store_customer'], ['b', 'stock_import']]) {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, 'flow.mjs'),
      "export function save(value, request) { return request('" + operation + "', {value}) }");
  }
  writeFileSync(join(folder, 'status.md'),
    '## 讨论稿\n\n建议删除现行的领用核验要求。\n\n## 现行制度\n\n现行条款 1　须留存记录。\n\n建议取消现行的复核步骤。\n\n现行条款 2　按时保管。\n');
  const task = build('核对同名操作');
  const rows = task.inventory.filter(row => row.path === 'status.md' && row.clause);
  assert.deepEqual(rows.map(row => row.status), ['proposal', 'current', 'proposal', 'current']);
  const work = task.items.filter(item => item.question.includes('save'));
  assert.equal(work.length, 2);
  for (const item of work) {
    const local = task.inventory.filter(row => item.rows.includes(row.id));
    assert.equal(local.filter(row => row.kind === 'use').length, 1);
    assert.equal(new Set(local.map(row => row.path)).size, 1);
    const scope = run(['resume', task.task, '--item', item.item]);
    assert.equal(new Set(scope.locations.map(row => row.path)).size, 1);
    assert.equal(new Set(scope.facts.map(row => row.path)).size, 1);
    const body = { workspace: task.workspace, task: task.task, item: item.item, input: scope.next.input,
      revision: 0, claims: [], unknown: ['仍缺外部调用方'] };
    assert.equal(run(['submit', task.task, '--item', item.item, '--file', '-'], JSON.stringify(body)).revision, 1);
    assert.deepEqual(run(['read', task.task, '--result', item.item, '--revision', '1']).content, body);
  }
  assert.equal(run(['resume', task.task]).next.revision, 0);
  assert.equal(run(['resume', task.task]).items.filter(item => item.revision === 1).length, 2);
});

test('a blocked subdirectory stays visible as a gap, while losing the root denies the whole build', () => {
  const { run, root, w } = setup('权限', 'examples/office/inputs', [['来源', 'directory', '.']]);
  const folder = join(root, 'inputs');
  mkdirSync(join(folder, 'restricted'));
  const hook = join(base, 'blocked.mjs');
  writeFileSync(hook, `import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { resolve } from 'node:path';
    const read = fs.readdirSync;
    fs.readdirSync = (path, options) => {
      if (resolve(path) === process.env.KB_BLOCKED) throw Object.assign(new Error('denied'), {code:'EACCES'});
      return read(path, options);
    };
    syncBuiltinESMExports();`);
  function blocked(path, args = ['build', '--source', '来源', '--goal-file', '-']) {
    const result = spawnSync(process.execPath, [
      '--import', pathToFileURL(hook).href, join(w, 'kit/cli/kb.mjs'), w, ...args, '--json',
    ], { cwd, input: '核对材料', encoding: 'utf8', env: { ...process.env, KB_BLOCKED: path }, timeout: 20_000 });
    return { code: result.status, body: JSON.parse(result.stdout) };
  }
  const partial = blocked(join(folder, 'restricted'));
  assert.equal(partial.code, 0);
  assert.ok(partial.body.inventory.some(row => row.kind === 'gap' && row.where.includes('restricted/')));
  assert.ok(partial.body.inventory.some(row => row.kind === 'exit' && row.path === 'handbook.md'));
  const facts = blocked(join(folder, 'restricted'), ['review', partial.body.task, '--section', '/facts']);
  assert.equal(facts.code, 0);
  assert.ok(facts.body.review.records.some(record => record.value.path === 'handbook.md'));
  assert.equal(blocked(folder).code, 3);
  assert.equal(run(['status']).tasks.length, 1);
});

test('a narrowed investigation cannot disclose the revoked predecessor through status or resume', () => {
  const source = join(base, '受限材料');
  mkdirSync(join(source, 'one'), { recursive: true });
  mkdirSync(join(source, 'two'));
  writeFileSync(join(source, 'one', 'public.md'), '# 办法\n\n先登记。\n');
  writeFileSync(join(source, 'two', 'private.md'), '# 办法\n\n仅供旧来源查看的制度。\n');
  const { root, run, build, sources } = setup('范围', source, [['A', 'directory', 'one'], ['B', 'directory', 'two']]);
  const goal = '核对办理';
  const original = build(goal);
  const args = ['build', '--previous', original.task, '--source', 'A', '--goal-file', '-'];
  const narrow = run(args, goal);
  const secret = '仅供旧来源查看的制度';
  assert.ok(!JSON.stringify(narrow).includes(secret));
  assert.ok(!JSON.stringify(narrow).includes('private.md'));
  assert.ok(narrow.incrementalLimit);
  renameSync(join(root, 'inputs/two'), join(root, 'outside'));
  for (const command of ['status', 'resume']) {
    const now = run([command, narrow.task]);
    assert.ok(!JSON.stringify(now).includes(secret));
    assert.ok(!JSON.stringify(now).includes('private.md'));
    assert.ok(now.inventory.some(row => row.source === 'A'));
  }
  const repeat = run(args, goal);
  assert.ok(!JSON.stringify(repeat).includes(secret));
  assert.deepEqual(repeat.sources.map(row => row.id), [sources[0].id]);
});

test('unsupported expressions and assignments do not silently disappear or invent effects', () => {
  const { build, root } = setup('语法', 'examples/office/inputs', [['来源', 'directory', '.']]);
  const folder = join(root, 'inputs');
  writeFileSync(join(folder, 'effects.mjs'), [
    "export function conditional(x, request) { return x ? request('bind', {x}) : null }",
    "export function cancel(order) { order.status = 'CANCELLED'; return 'ok' }",
    "export function visit(api, link) { return api.get('bind', {link}) }",
    "export function fallback(states, id) { return states.get(id) || 'UNKNOWN' }",
    "export function fail() { try { return f() } catch { return 'x' } }",
    "export function field(saved) { return saved.id }",
    "export function empty() { return '' }",
    "export function replace(request, x) { let saved = request('bind', {x}); saved = request('other', {x}); return request('use', {id:saved.id}) }",
  ].join('\n'));
  writeFileSync(join(folder, 'effects.py'), [
    'def apply(op, state, data):',
    "    state['audit'][data['key']] = 'DONE'",
    "    if op == 'first':",
    "        if data.get('ready') and state['cases'].get(data['key']) == 'PENDING':",
    "            return 'ok'",
    "    elif op == 'result.v1':",
    "        key = data.get('caseId')",
    "        state['drafts'][key] = state['cases'].get(key)",
    "        raise ValueError('BAD')",
    'def cancel(order):',
    "    order.status = 'CANCELLED'",
    "    return 'ok'",
  ].join('\n'));
  const { inventory, items } = build('核对受控语法');
  assert.ok(inventory.some(row => row.kind === 'gap' && row.affects === 'conditional'));
  assert.equal(inventory.filter(row => row.kind === 'exit' && row.entry === 'cancel' && row.did.length).length, 2);
  assert.equal(inventory.filter(row => row.kind === 'state' && row.values.includes('CANCELLED')).length, 2);
  assert.ok(inventory.some(row => row.kind === 'use' && row.entry === 'visit' && row.uses === 'bind'));
  assert.ok(!inventory.some(row => row.kind === 'state' && ['api', 'data', 'states'].includes(row.owner)));
  assert.ok(inventory.some(row => row.kind === 'state' && row.values.includes('PENDING')));
  assert.ok(!inventory.some(row => row.kind === 'exit' && row.entry === 'fail'));
  assert.ok(inventory.some(row => row.kind === 'exit' && row.returns === 'saved.id'));
  assert.ok(inventory.some(row => row.kind === 'exit' && row.returns === ''));
  assert.ok(!inventory.some(row => row.kind === 'use' && row.uses === 'BAD'));
  const uses = inventory.filter(row => row.kind === 'use' && row.entry === 'replace');
  assert.ok(!uses.find(row => row.uses === 'bind').result.includes('saved.id'));
  assert.ok(uses.find(row => row.uses === 'other').result.includes('saved.id'));
  const message = inventory.find(row => row.kind === 'message' && row.way === '接收');
  assert.deepEqual(message.keys, ['caseId']);
  assert.ok(inventory.some(row => row.entry === 'apply/result.v1' && row.kind === 'entry'));
  const work = items.find(row => row.question.includes('apply/result.v1'));
  assert.ok(inventory.some(row => work.rows.includes(row.id) && row.kind === 'event' && row.on.includes('audit')));
  assert.equal(new Set(inventory.map(row => row.id)).size, inventory.length);
});

test('a proposal heading and local wording constrain the status of individual clauses', () => {
  const { build, root } = setup('效力', 'examples/office/inputs', [['来源', 'directory', '.']]);
  writeFileSync(join(root, 'inputs/status.md'), [
    '# 现行制度', '', '现行条款 4　资格核验未通过的，不得发放。', '', '拟于下月取消复核。', '',
    '# 讨论稿', '', '## 资格', '', '现行条款 1　当系统离线时，应当先核对当班记录。',
  ].join('\n'));
  const rows = build('核对效力').inventory.filter(row => row.path === 'status.md' && row.clause);
  assert.deepEqual(rows.map(row => row.status), ['current', 'proposal', 'unknown']);
  assert.deepEqual(rows[2].exceptions, ['当系统离线时']);
});

test('a local item never returns the text of a different restricted document', () => {
  const { root, w, build } = setup('局部', 'examples/office/inputs', [['来源', 'directory', '.']]);
  const task = build('核对制度');
  const local = task.items.find(row => row.question.includes('handbook.md'));
  const hook = join(base, 'denied.mjs');
  writeFileSync(hook, `import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = (path, ...args) => {
      if (path === process.env.KB_DENIED) throw Object.assign(new Error('denied'), {code:'EACCES'});
      return read(path, ...args);
    };
    syncBuiltinESMExports();`);
  const resume = (...args) => spawnSync(process.execPath, [
    '--import', pathToFileURL(hook).href, join(w, 'kit/cli/kb.mjs'), w, 'resume', task.task, ...args,
  ], { cwd, encoding: 'utf8', env: { ...process.env, KB_DENIED: join(root, 'inputs/memo.md') }, timeout: 20_000 });
  assert.equal(resume().status, 3);
  const result = resume('--item', local.item);
  assert.equal(result.status, 0);
  assert.ok(!result.stdout.includes('拟讨论取消'));
  assert.equal(JSON.parse(result.stdout).next.item, local.item);
});

test('implicit exits survive unresolved effects and assignment reads the previous value first', () => {
  const { build, root } = setup('入口边界', 'examples/office/inputs', [['来源', 'directory', '.']]);
  const folder = join(root, 'inputs');
  writeFileSync(join(folder, 'effects.py'), [
    'def cancel(order):', '    """取消操作"""', '    order.status = "DONE"',
    'def empty():', '    pass',
    'def accept(state, data):', '    if data.type == "answer.v1":',
    '        state["rows"][data["caseId"]] = "DONE"',
    'def mark(state):', '    state["rows"][next_id("order")] = "OPEN"',
  ].join('\n'));
  writeFileSync(join(folder, 'effects.js'), [
    'export function send(x) { let a; notify(x) }',
    'export function stop(x) { try { return f(x) } catch { return 1 } }',
    "export function replace(x, request) { let saved = request('bind', {x}); saved = request('confirm', {id:saved.id}); return request('finish', {id:saved.id}) }",
  ].join('\n'));
  const { inventory } = build('核对数据流');
  const exit = name => inventory.find(row => row.kind === 'exit' && row.entry === name);
  assert.equal(exit('cancel').returns, '隐式结束');
  assert.ok(exit('cancel').did[0].includes('DONE'));
  assert.equal(exit('empty').returns, '隐式结束');
  assert.equal(exit('send').returns, '隐式结束');
  assert.ok(exit('send').effects.incomplete);
  assert.equal(exit('stop'), undefined);
  assert.ok(inventory.some(row => row.uses === 'order' && row.entry === 'mark'));
  assert.ok(inventory.some(row => row.kind === 'message' && row.keys.includes('caseId')));
  const binding = inventory.find(row => row.uses === 'bind');
  assert.ok(binding.result.includes('confirm.id'));
  assert.ok(!binding.result.includes('finish.id'));
  assert.ok(inventory.find(row => row.uses === 'confirm').result.includes('finish.id'));
});

test('a full-file reading matches clauses in any order without forcing unmatched rows', () => {
  const { run, build } = setup('条款', 'examples/office/inputs', [['资料', 'directory', '.']]);
  const task = build('核对三条要求');
  const item = task.next.item;
  const raw = run(['read', task.task, '--item', item, '--source', '资料', '--path', 'handbook.md', '--independent']);
  const clauses = raw.content.split(/\r?\n/).filter(line => line.startsWith('现行条款'));
  const expected = task.inventory.filter(row => row.path === 'handbook.md' && row.clause);
  const rows = clauses.map((returns, index) => ({
    by: 'read', kind: 'exit', id: String(index + 1), entry: '设备交付办法', clause: '现行条款 ' + (index + 1),
    returns, did: [], evidence: [raw.evidence],
  }));
  function submit(revision, inventory) {
    const body = { workspace: task.workspace, task: task.task, item, revision, input: raw.input, inventory };
    run(['submit', task.task, '--item', item, '--file', '-'], JSON.stringify(body));
    return run(['resume', task.task]).comparison;
  }
  const single = submit(0, [rows[2]]);
  assert.deepEqual(single.matched, [expected[2].id]);
  assert.ok(single.onlyScan.includes(expected[0].id) && single.onlyScan.includes(expected[1].id));
  const reversed = submit(1, [...rows].reverse());
  assert.equal(reversed.matched.length, 3);
  assert.equal(reversed.changed.length, 0);
  const changed = submit(2, [{ ...rows[1], returns: '替换后的结果' }]);
  assert.deepEqual(changed.changed, [expected[1].id]);
});

test('list and table proposals override a current heading', () => {
  const { root, build } = setup('提案', 'examples/office/inputs', [['资料', 'directory', '.']]);
  writeFileSync(join(root, 'inputs/updates.md'),
    '# 现行制度\n\n- 拟于下月取消复核。\n\n| 项目 | 处理 |\n| --- | --- |\n| 复核 | 拟于下月取消 |\n');
  const rows = build('判断效力').inventory.filter(row => row.path === 'updates.md' && row.clause);
  assert.deepEqual(rows.map(row => row.status), ['proposal', 'proposal']);
});
