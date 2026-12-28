import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';
import { excluded, receiver, sender } from './fixtures/exploration.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-exploration-'));
after(() => rmSync(base, { recursive: true, force: true }));
const workspace = join(base, 'workspace');
buildWorkspace(workspace);
const kit = path => import(pathToFileURL(join(workspace, 'kit', path)).href);
const { openScan } = await kit('adapters/workspace/scan-store.mjs');
const { productionSources } = await kit('adapters/sources/production.mjs');
const { exploreSources } = await kit('app/production/exploration.mjs');
const { sourceReadFeedback, reviewFeedback } = await kit('app/production/exploration-feedback.mjs');
const { advance } = await kit('app/production/item.mjs');
const { reviewOutput } = await kit('app/production/review-output.mjs');
const { review } = await kit('app/production/review.mjs');
const { productionRuntime } = await kit('api/production-runtime.mjs');
const { mergeProductionCandidates } = await kit('app/production/coverage.mjs');
const { assembleManagedWorkspace } = await kit('api/managed-workspace.mjs');

const client = join(base, 'client');
const sink = join(base, 'sink');
mkdirSync(client);
mkdirSync(sink);
writeFileSync(join(client, 'dispatch.mjs'), sender);
writeFileSync(join(sink, 'ledger.memo'), receiver);
writeFileSync(join(sink, 'repeat.memo'), 'crate.move.v1\n'.repeat(9));
writeFileSync(join(sink, 'unavailable.memo'), Buffer.from([255, 0]));
writeFileSync(join(sink, 'excluded.memo'), excluded);

function run(args, input, code = 0) {
  const command = [join(workspace, 'kb.cmd'), ...args, '--json'].map(part => '"' + part + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
    cwd: base, windowsVerbatimArguments: true, input, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources: [
  { id: 'client', kind: 'directory', root: '../client' }, { id: 'sink', kind: 'directory', root: '../sink' },
] }));
const built = run(['build', '--source', 'client', '--source', 'sink', '--goal-file', '-'], 'Check effects and receipt of a crate move');
const io = productionRuntime(workspace).production;
const identity = { workspace: built.workspace, task: built.task, guide: built.processing };
const sources = openScan(workspace, built.workspace, built.task).surveyInput().sources;
const rawRead = productionSources(workspace).read;
const observations = () => {
  const db = new DatabaseSync(join(workspace, '.kb', 'tasks.sqlite'), { readOnly: true });
  try {
    return db.prepare('SELECT (SELECT count(*) FROM observations) AS observations, ' +
      '(SELECT count(*) FROM submissions) AS submissions').get();
  } finally { db.close(); }
};

test('fixed material reaches the original call and receiver without the parser or candidate', () => {
  const retained = run(['read', built.task, '--item', built.next.item, '--source', 'sink', '--path', 'ledger.memo']);
  const claim = { workspace: built.workspace, task: built.task, item: built.next.item, input: retained.input,
    revision: retained.revision, claims: [{ subject: 'producer-review-only', kind: 'document',
      scope: 'crate receipt', text: 'Keep the incoming binTag as receipt tag.', evidence: [retained.evidence] }] };
  assert.equal(run(['submit', built.task, '--item', built.next.item, '--file', '-'], JSON.stringify(claim)).revision, 1);
  const smallHistory = run(['read', built.task, '--result', built.next.item, '--revision', '1']);
  assert.ok(smallHistory.next.evidence.includes(retained.evidence));
  assert.equal(smallHistory.next.evidenceContext, undefined);
  const before = observations();
  // A host may supply a narrower current grant than the saved membership.
  const scoped = sources.map(source => source.id === 'sink' ? { ...source,
    selection: { version: 'reader', paths: ['ledger.memo', 'repeat.memo', 'unavailable.memo'] } } : source);
  const calls = [];
  const read = (...args) => {
    calls.push(args[2]);
    assert.notEqual(args[2], 'excluded.memo');
    return rawRead(...args);
  };
  const explore = request => exploreSources(identity, scoped, read, JSON.stringify(request));
  const list = explore({ action: 'list', pageSize: 1 });
  assert.equal(list.members, 4);
  assert.equal(calls.length, 0);
  assert.throws(() => exploreSources(identity, sources, read, JSON.stringify({
    action: 'list', pageSize: 1, cursor: list.nextCursor,
  })), { result: 'stale_input' });

  const records = [];
  const repeats = [];
  let cursor;
  let lastFailure;
  do {
    const page = explore({ action: 'find', literal: 'crate.move.v1', cursor, pageSize: 2 });
    cursor = page.nextCursor;
    records.push(...page.records);
    repeats.push(...page.records.filter(row => row.at.path === 'repeat.memo').flatMap(row => row.hits.map(hit => hit.line)));
    lastFailure ??= page.lastFailure;
  } while (cursor);
  assert.deepEqual(repeats, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(lastFailure.at.path, 'unavailable.memo');
  assert.match(records.find(row => row.at.path === 'dispatch.mjs').hits[0].text, /bus\.post\(\{type: 'crate\.move\.v1', binTag: label\}\)/);
  assert.match(records.find(row => row.at.path === 'ledger.memo').hits[0].text, /incoming binTag as receipt tag/);
  assert.ok(!JSON.stringify(records).includes('PRIVATE-HEADER'));
  const locations = records.filter(row => ['dispatch.mjs', 'ledger.memo'].includes(row.at.path))
    .map(row => ({ ...row.at, lines: row.hits[0].lines }));
  const both = explore({ action: 'read', locations });
  assert.equal(both.result, 'ok');
  assert.match(both.records[0].content, /label = binTag/);
  assert.match(both.records[1].content, /incoming binTag/);
  assert.ok(both.records.every(row => row.digest));
  assert.ok(!JSON.stringify(both).includes(claim.claims[0].subject));
  assert.deepEqual(observations(), before);
  const previousCallCount = calls.length;
  assert.throws(() => explore({ action: 'read', locations: [locations[0], { ...locations[1], snapshot: 'old' }] }),
    { result: 'stale_input' });
  assert.throws(() => explore({ action: 'read', locations: [{ ...locations[1], path: 'excluded.memo' }] }),
    { result: 'out_of_scope' });
  assert.equal(calls.length, previousCallCount);
});

test('a normal read and review distinguish equal returns, with a bounded current view and recoverable history', () => {
  const args = ['read', built.task, '--item', built.next.item, '--source', 'client', '--path', 'dispatch.mjs'];
  const accepted = run(args);
  assert.match(accepted.content, /record\.flag = 'staged'/);
  const loaded = io.state.histories(built.workspace, built.task, undefined, true);
  const [history] = loaded;
  const source = sources.find(source => source.id === 'client');
  const raw = rawRead(built.task, source, 'dispatch.mjs');
  const read = sourceReadFeedback(source, raw.observation, raw.content, raw.coverage, history.task.scan);
  const early = read.exits.records.find(row => row.line === 3);
  const staged = read.exits.records.find(row => row.line === 5);
  assert.equal(early.resolvedReturn, staged.resolvedReturn);
  assert.deepEqual(early.effects.writes, []);
  assert.deepEqual(staged.effects.writes, [{ owner: 'record.flag', value: 'staged' }]);
  assert.equal(early.original.trim(), "if (lane === 'archive') return 'QUEUED';");
  const followed = exploreSources(identity, sources, rawRead, JSON.stringify({ action: 'read', locations: [read.original] }));
  assert.equal(followed.records[0].digest, raw.observation.digest);

  const report = review(loaded, [], true);
  const changes = mergeProductionCandidates(loaded, []);
  const failure = { source: 'sink', path: 'not-a-member.memo', id: 'observed-missing' };
  const histories = [{ ...history, observations: [...history.observations, failure] }, ...loaded.slice(1)];
  const current = reviewFeedback(histories, report, changes, [], rawRead);
  const alternative = current.alternatives.records.find(row => row.returns === 'QUEUED');
  assert.equal(alternative.actionVariants, 2);
  assert.ok(alternative.originals.some(row => row.material.text?.includes("record.flag = 'staged'")));
  assert.ok(alternative.originals.some(row => row.material.text?.includes("if (lane === 'archive') return 'QUEUED'")));
  const memberCall = alternative.originals.find(row => row.material.text?.includes('repo.save(record)') && row.parsing === 'partial');
  assert.ok(memberCall);
  const payloads = current.alternatives.records.find(row => row.returns === 'MOVED');
  assert.equal(payloads.actionVariants, 2);
  assert.ok(payloads.originals.some(row => row.material.text?.includes('binTag: label')));
  assert.ok(payloads.originals.some(row => row.material.text?.includes('binTag: reservationTag')));
  assert.equal(current.lastFailedRead.records[0].at.path, failure.path);
  const ordinary = { workspace: built.workspace, task: built.task, result: 'reviewed', current,
    gaps: Array.from({ length: 4000 }, (_, index) => 'historical description '.repeat(3) + index) };
  const summary = reviewOutput(ordinary, {}, 'pinned');
  assert.equal(summary.review.mode, 'summary');
  assert.equal(summary.current.lastFailedRead.records[0].at.path, failure.path);
  assert.equal(summary.review.sections.find(section => section.section === '/gaps').total, 4000);
  const page = reviewOutput(ordinary, { section: '/gaps', pageSize: 1 }, 'pinned');
  assert.equal(page.review.records[0].value, ordinary.gaps[0]);
  assert.ok(page.review.nextCursor);

  const original = readFileSync(join(sink, 'ledger.memo'), 'utf8');
  const at = exploreSources(identity, sources, rawRead, JSON.stringify({ action: 'list', source: 'sink' }))
    .records.find(row => row.at.path === 'ledger.memo').at;
  try {
    writeFileSync(join(sink, 'ledger.memo'), original.replace('incoming', 'different'));
    const changed = exploreSources(identity, sources, rawRead, JSON.stringify({ action: 'read', locations: [at] }));
    assert.equal(changed.records[0].state, 'stale_input');
    assert.equal(changed.records[0].content, undefined);
  } finally { writeFileSync(join(sink, 'ledger.memo'), original); }
});

test('the launcher exposes original navigation and ordinary feedback through the production entries', () => {
  const args = ['resume', built.task, '--independent', '--request-file', '-'];
  const before = observations();
  const find = { action: 'find', literal: 'crate.move.v1', pageSize: 1 };
  const first = run(args, JSON.stringify(find));
  const second = run(args, JSON.stringify({ ...find, cursor: first.nextCursor }));
  assert.equal(first.records[0].at.path, 'dispatch.mjs');
  assert.equal(first.records[0].hits[0].line, 10);
  assert.equal(second.records[0].at.path, 'excluded.memo');
  const original = run(args, JSON.stringify({ action: 'read', locations: [{ ...first.records[0].at, lines: '8-12' }] }));
  assert.match(original.records[0].content, /label = binTag/);
  assert.ok(!('next' in first));
  assert.ok(!('candidate' in first));
  assert.ok(!('evidence' in original.records[0]));
  const launcherRead = ['read', built.task, '--item', built.next.item];
  assert.equal(run([...launcherRead, '--evidence', original.records[0].digest], undefined, 2).result, 'invalid_arguments');
  assert.equal(run(args, JSON.stringify({ action: 'list', source: 'outside-task' }), 3).result, 'out_of_scope');
  assert.deepEqual(observations(), before);

  const normal = run([...launcherRead, '--source', 'client', '--path', 'dispatch.mjs', '--find', 'QUEUED', '--lines', '3-5']);
  assert.equal(normal.current.matches.hits[0].line, 3);
  assert.ok(Array.isArray(normal.next.evidence));
  assert.equal(normal.next.evidenceContext, undefined);
  assert.match(normal.current.matches.hits[0].text, /record\.flag = 'staged'/);
  const otherItem = built.items.find(item => item.investigation?.path === 'ledger.memo');
  const nonRoot = run(['read', built.task, '--item', otherItem.item, '--source', 'client', '--path', 'dispatch.mjs']);
  assert.match(nonRoot.content, /repo\.save\(record\)/);
  assert.equal(normal.current.parsed.status, 'partial');
  assert.equal(nonRoot.current.parsed.status, 'partial');
  assert.equal(nonRoot.current.parsed.scope, 'loaded_work_items');
  const staged = nonRoot.current.exits.records.find(row => row.line === 5);
  assert.deepEqual(staged?.effects?.writes, [{ owner: 'record.flag', value: 'staged' }]);
  const ordinary = run(['review', built.task]);
  assert.ok(ordinary.current.alternatives.records.some(row => row.returns === 'QUEUED'));
  const summary = run(['review', built.task, '--summary']);
  assert.equal(summary.review.mode, 'summary');
  assert.ok(summary.current.alternatives.records.length);
  const context = run(['review', built.task, '--section', '/current/alternatives/records']);
  assert.deepEqual(context.review.records.map(row => row.value.returns), ['QUEUED', 'MOVED']);
});

test('large ordinary and historical reads page current evidence without repeating it', t => {
  const file = 'many-entries.mjs';
  const filePath = join(client, file);
  const lines = Array.from({ length: 310 }, (_, index) => `export function point${index}() { return 'seen'; }`);
  writeFileSync(filePath, lines.join('\n') + '\n');
  try {
    const task = run(['build', '--source', 'client', '--goal-file', '-'], 'Read a small passage from a large fixed inventory');
    const read = ['read', task.task, '--item', task.next.item];
    const target = [...read, '--source', 'client', '--path', file];
    const passage = run([...target, '--lines', '1-2']);
    const expected = advance(io.state.histories(task.workspace, task.task, task.next.item)[0]).next.evidence;
    const bytes = Buffer.byteLength(JSON.stringify(passage));
    t.diagnostic(`${bytes} bytes with ${expected.length} evidence entries available`);
    assert.ok(expected.length > 300);
    assert.equal(passage.content, lines.slice(0, 2).join('\n'));
    assert.ok(expected.includes(passage.evidence));
    assert.equal(passage.input, passage.next.input);
    assert.ok(passage.next.evidence === undefined, 'the ordinary read repeated the full evidence list');
    assert.ok(bytes < 8192);
    const location = passage.next.evidenceContext;
    assert.equal(location.total, expected.length);
    assert.equal(location.limited, true);
    assert.deepEqual(run([...target, '--lines', '1-2']).next.evidenceContext, location);

    const found = run([...target, '--find', 'point1', '--lines', '1-2']);
    assert.equal(found.current.matches.hits[0].line, 2);
    assert.equal(found.evidence, undefined);
    assert.equal(found.version, passage.version);
    assert.deepEqual(found.next.evidenceContext, location);

    const pageArgs = [...read, '--section', location.section];
    const page = run([...pageArgs, '--cursor', location.cursor]);
    assert.equal(page.input, passage.input);
    assert.equal(page.revision, passage.revision);
    assert.deepEqual(page.review.records.map(record => record.value), expected.slice(0, 50));
    const added = run([...target, '--lines', '2-3']);
    assert.notEqual(added.input, passage.input);
    assert.equal(run([...pageArgs, '--cursor', location.cursor], undefined, 4).result, 'stale_input');

    const independent = run([...target, '--lines', '1-2', '--independent']);
    assert.equal(independent.content, passage.content);
    assert.equal(independent.next.evidence, undefined);
    assert.equal(independent.next.evidenceContext, undefined);
    assert.equal(run([...pageArgs, '--independent'], undefined, 2).result, 'invalid_arguments');

    const submit = (evidence, text) => {
      const raw = JSON.stringify({ workspace: task.workspace, task: task.task, item: task.next.item,
        input: evidence.input, revision: evidence.revision, claims: [{ subject: 'point-note', kind: 'document',
          scope: 'visible source lines', text, evidence: [evidence.evidence] }] });
      const saved = run(['submit', task.task, '--item', task.next.item, '--file', '-'], raw);
      assert.equal(saved.revision, evidence.revision + 1);
      return raw;
    };
    const historicalRead = ['read', task.task, '--result', task.next.item, '--revision', '1'];
    const raw = submit(added, 'The second and third functions return seen.');
    const firstHistory = run(historicalRead);
    const historicalBytes = Buffer.byteLength(JSON.stringify(firstHistory));
    assert.ok(firstHistory.next.evidence === undefined, `historical read repeated the current evidence list (${historicalBytes} bytes)`);
    const oldLocation = firstHistory.next.evidenceContext;
    assert.equal(oldLocation.total, expected.length + 1);

    const last = run([...target, '--lines', '3-4']);
    submit(last, 'The third and fourth functions return seen.');
    const current = run([...target, '--lines', '3-4']);
    const historical = run(historicalRead);
    assert.equal(historical.revision, 1);
    assert.equal(historical.input, added.input);
    assert.equal(historical.raw, raw);
    assert.deepEqual(historical.content, firstHistory.content);
    assert.deepEqual(historical.dependencies, firstHistory.dependencies);
    assert.ok(historical.dependencies.some(ref => ref.id === added.evidence));
    assert.equal(historical.next.item, task.next.item);
    assert.equal(historical.next.revision, 2);
    assert.equal(historical.next.input, current.input);
    assert.notEqual(historical.input, historical.next.input);
    assert.deepEqual(historical.next.evidenceContext, current.next.evidenceContext);
    assert.ok(Buffer.byteLength(JSON.stringify(historical.next)) < 1024);
    assert.equal(run([...pageArgs, '--cursor', oldLocation.cursor], undefined, 4).result, 'stale_input');

    const expectedCurrent = advance(io.state.histories(task.workspace, task.task, task.next.item)[0]).next.evidence;
    const recovered = [];
    let cursor = historical.next.evidenceContext.cursor;
    while (cursor) {
      const response = run([...pageArgs, '--cursor', cursor]);
      assert.equal(response.input, historical.next.input);
      assert.equal(response.revision, historical.next.revision);
      recovered.push(...response.review.records.map(record => record.value));
      cursor = response.review.nextCursor;
    }
    assert.deepEqual(recovered, expectedCurrent);

    writeFileSync(filePath, lines.join('\n') + '\n// Changed source\n');
    const blocked = run(historicalRead);
    assert.equal(blocked.next, null);
    assert.deepEqual(blocked.content, firstHistory.content);
  } finally { rmSync(filePath); }
});

test('managed original navigation rechecks investigation grants and only visits requested sources', async () => {
  const visited = [];
  let investigate = true;
  let sinkGranted = true;
  let scope = 'production';
  const ports = { version: 'exploration-managed-fixture', source({ id }) {
    visited.push(id);
    if (id === 'client') return { version: 'client-files', paths: ['dispatch.mjs'] };
    if (sinkGranted) return { version: 'sink-files', paths: ['ledger.memo', 'repeat.memo'] };
  } };
  const inactive = () => ({ status: 'raw', reason: 'inactive' });
  const api = assembleManagedWorkspace(workspace, ports, { select: inactive, recheck: inactive }, {
    conventionWorkspaceV: 1,
    grant(_task, purpose) {
      if (purpose === 'review') return;
      return purpose !== 'investigate' || investigate ? { actor: 'fixture', scope } : undefined;
    },
  });
  const task = await api.run(['build', '--source', 'client', '--source', 'sink', '--goal-file', '-'], 'Read granted material');
  const args = ['resume', task.task, '--independent', '--request-file', '-'];
  const item = ['read', task.task, '--item', task.next.item];
  const normal = [...item, '--source', 'client', '--path', 'dispatch.mjs'];
  const page = [...item, '--section', '/next/evidence'];
  const list = { action: 'list', source: 'sink', pageSize: 1 };
  const first = await api.run(args, JSON.stringify(list));
  assert.equal(first.records[0].at.path, 'ledger.memo');
  assert.ok(first.nextCursor);
  assert.ok((await api.run(page)).review.records.length);

  scope = 'changed-production';
  await assert.rejects(api.run(args, JSON.stringify({ ...list, cursor: first.nextCursor })), { result: 'stale_input' });
  investigate = false;
  visited.length = 0;
  await assert.rejects(api.run(args, JSON.stringify(list)), { result: 'out_of_scope' });
  await assert.rejects(api.run(normal), { result: 'out_of_scope' });
  await assert.rejects(api.run(page), { result: 'out_of_scope' });
  assert.deepEqual(visited, []);

  investigate = true;
  sinkGranted = false;
  const visible = await api.run(args, JSON.stringify({ ...list, source: 'client' }));
  assert.deepEqual(visible.records.map(row => row.at.path), ['dispatch.mjs']);
  assert.ok(visited.length && visited.every(source => source === 'client'));
  await assert.rejects(api.run(args, JSON.stringify(list)), { result: 'out_of_scope' });
});

test('large fixed members from directory, Git, and managed sources request a range and support reading it', () => {
  const path = 'appendix.memo';
  const text = 'cover\nRead this line.\n' + 'x'.repeat(2 * 1024 * 1024);
  const pin = { revision: 'controlled-copy', scope: 'reviewed-draft' };
  const member = { path, locator: 'copy', sha256: createHash('sha256').update(text).digest('hex'),
    bytes: Buffer.byteLength(text) };
  const remote = { id: 'large', root: '', kind: 'managed', managed: pin,
    files: { [path]: null }, members: { [path]: member }, skipped: { [path]: '文件超过 2 MiB' } };
  const unexpected = () => assert.fail('The original reader requested another source operation');
  const { read } = productionSources(workspace, { version: 'managed-large-fixture', sourceProvider: {
    sourceV: 1, version: 'pinned', open: unexpected, list: unexpected, diff: unexpected,
    read(request) {
      assert.deepEqual(request, { id: 'large', pin, member });
      return { status: 'ok', pin, member, text };
    },
  } });
  const root = join(base, 'large-input');
  mkdirSync(root);
  writeFileSync(join(root, path), text);
  const git = (...args) => execFileSync('git', ['-c', 'init.templateDir=', '-c', 'core.hooksPath=NUL',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '--', path);
  git('commit', '-qm', 'Seal large material');
  const tree = { ...remote, managed: undefined, members: undefined, kind: 'git', root,
    commit: git('rev-parse', 'HEAD'), files: { [path]: git('rev-parse', 'HEAD:' + path) } };
  const directory = { ...tree, kind: 'directory', commit: undefined, files: { [path]: member.sha256 } };
  for (const [source, adapter] of [[directory, rawRead], [tree, rawRead], [remote, read]]) {
    const explore = input => exploreSources(identity, [source], adapter, JSON.stringify(input));
    const listed = explore({ action: 'list' }).records[0];
    assert.equal(listed.limited, true, source.kind);
    assert.equal(listed.at.version, source.files[path] ?? member.sha256, source.kind);
    assert.equal(explore({ action: 'read', locations: [listed.at] }).records[0].state, 'narrow_range', source.kind);
    assert.equal(explore({ action: 'find', literal: 'Read' }).lastFailure.state, 'narrow_range', source.kind);
    const range = explore({ action: 'read', locations: [{ ...listed.at, lines: '2-2' }] }).records[0];
    assert.equal(range.content, 'Read this line.', source.kind);
    assert.deepEqual(range.coverage.remaining, ['1-1', '3-3'], source.kind);
  }
});

test('an unavailable managed member does not obstruct others, but later denial and version changes still block', async () => {
  const pin = { revision: 'fixed-remote', scope: 'reader' };
  const inputs = ['a', 'b', 'c'].map(name => {
    const text = `Label ${name}\n`;
    return { text, member: { path: `${name}.memo`, locator: name,
      sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) } };
  });
  const failures = new Map();
  const visited = [];
  const provider = { sourceV: 1, version: 'remote-fixture',
    open: () => ({ status: 'ok', pin }),
    list: () => ({ status: 'ok', pin, members: inputs.map(row => row.member) }),
    read({ member }) {
      visited.push(member.path);
      const status = failures.get(member.path);
      return status ? { status } : { status: 'ok', pin, member, text: inputs.find(row => row.member.path === member.path).text };
    },
    diff: () => assert.fail('A fixed-source request called diff'),
  };
  const noConvention = () => ({ status: 'raw', reason: 'inactive' });
  const api = assembleManagedWorkspace(workspace, { version: 'exploration-temporary-member', sourceProvider: provider },
    { select: noConvention, recheck: noConvention },
    { conventionWorkspaceV: 1, grant: () => ({ actor: 'fixture', scope: 'explore' }) });
  const config = { format: 1, sources: [
    { id: 'client', kind: 'directory', root: '../client' }, { id: 'sink', kind: 'directory', root: '../sink' },
    { id: 'remote', kind: 'managed' },
  ] };
  assert.equal((await api.run(['init', '--config-file', '-', '--apply'], JSON.stringify(config))).result, 'applied');
  const task = await api.run(['build', '--source', 'remote', '--goal-file', '-'], 'Inspect remote originals');
  const args = ['resume', task.task, '--independent', '--request-file', '-'];
  const explore = request => api.run(args, JSON.stringify(request));
  failures.set('b.memo', 'unavailable');
  const list = await explore({ action: 'list' });
  assert.deepEqual(list.records.map(row => row.at.path), ['a.memo', 'b.memo', 'c.memo']);
  await assert.rejects(api.run(['review', task.task, '--section', '/ranges']), { result: 'unavailable' });
  const [a, b] = list.records.map(row => row.at);
  assert.equal((await explore({ action: 'read', locations: [a] })).records[0].content, 'Label a\n');
  const partial = await explore({ action: 'read', locations: [a, b] });
  assert.deepEqual(partial.records.map(row => row.state), ['ok', 'unavailable']);
  assert.equal(partial.records[1].content, undefined);
  assert.equal((await explore({ action: 'find', literal: 'Label' })).lastFailure.at.path, 'b.memo');

  for (const [status, result] of [['denied', 'out_of_scope'], ['version_mismatch', 'stale_input']]) {
    failures.set('c.memo', status);
    visited.length = 0;
    await assert.rejects(explore({ action: 'read', locations: [a] }), { result });
    assert.ok(visited.includes('b.memo') && visited.includes('c.memo'));
  }
});
