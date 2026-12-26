import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { packageWorkspace } from './package-workspace.mjs';
import { packageAccess } from './package-access.mjs';

const { values } = parseArgs({ options: {
  dir: { type: 'string' }, clauses: { type: 'string', default: '10000' },
  'per-file': { type: 'string', default: '20' }, changes: { type: 'string', default: '1' },
  'batch-budget': { type: 'string', default: '1' }, 'batch-size': { type: 'string', default: '2048' },
} });
const clauses = Number(values.clauses);
const perFile = Number(values['per-file']);
const changedPages = Number(values.changes);
const batchBudget = Number(values['batch-budget']);
const batchSize = Number(values['batch-size']);
const pages = Math.ceil(clauses / perFile);
if (!values.dir || ![1, 20].includes(perFile) || !Number.isSafeInteger(clauses) || clauses < 1 || clauses > 1_000_000 ||
    !Number.isSafeInteger(changedPages) || changedPages < 1 || changedPages > pages ||
    !Number.isSafeInteger(batchBudget) || batchBudget < 1 || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 2048) throw new Error('Invalid scale experiment parameters');

const root = resolve(values.dir);
mkdirSync(root); // Keep earlier experiments and their exact snapshots.
const repo = join(root, 'formal');
const workspace = join(root, 'workspace');
const access = join(root, 'access');
const archives = join(root, 'archives');
for (const dir of [repo, workspace, access, archives, join(root, 'no-template')]) mkdirSync(dir);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
Object.assign(env, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1', KB_NODE_EXE: process.execPath });
const git = env.KB_GIT_EXE ?? 'git.exe';
const runGit = (...args) => execFileSync(git, args, { cwd: repo, env, encoding: 'utf8' }).trim();
runGit('init', '-q', '-b', 'main', '--template=' + root + '/no-template');
const rootId = 'object.shared';
const ref = 'refs/heads/main';
const target = 'scale';
const audience = 'synthetic';
const directorySize = 1000;
const recordPath = page => 'kb/' + String(Math.floor(page / directorySize)).padStart(6, '0') + '/' + name(page) + '.md';
const name = page => 'rule.case.' + String(page).padStart(7, '0');
const uniqueChanges = new Set(Array.from({ length: changedPages },
  (_, i) => Math.floor(i * pages / changedPages)));

function page(number, fresh) {
  const id = name(number);
  const count = Math.min(perFile, clauses - number * perFile);
  return {
    id, type: 'BusinessRule', name: '规则 ' + number, controls: rootId, event: '处理', stage: '执行',
    evidence: ['evidence.base'], claims: Array.from({ length: count }, (_, i) => ({
      id: 'check-' + i, label: '核对 ' + i, text: fresh && i === 0 ? '新结论' : '原结论', kind: 'implementation',
      when: { segment: number % 4, state: '待核' }, effect: { returns: fresh && i === 0 ? '新值' : '原值' },
      depends_on: number * perFile + i < 100_000 ? [rootId + '.key'] : [], evidence: ['evidence.base'],
    })),
  };
}
function* source(fresh) {
  if (!fresh) {
    yield ['kb/evidence.base.md', { id: 'evidence.base', name: '合成依据', type: 'Evidence',
      location: '受管生成材料', evidence: [] }];
    yield ['kb/root.md', { id: rootId, name: '公共影响对象', type: 'Object', key: { field: '编号' }, evidence: ['evidence.base'] }];
  }
  for (let i = 0; i < pages; i++) {
    if (!fresh || uniqueChanges.has(i)) yield [recordPath(i), page(i, fresh)];
  }
}
async function emitTree(fresh) {
  const child = spawn(git, ['fast-import', '--quiet'], {
    cwd: repo, env, stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true,
  });
  const closed = once(child, 'close');
  const write = async value => { if (!child.stdin.write(value)) await once(child.stdin, 'drain'); };
  const message = fresh ? 'synthetic delta' : 'synthetic initial';
  await write(`commit ${ref}
committer Scale Fixture <fixture@example.invalid> 1774502400 +0000
data ${message.length}
${message}
`);
  if (fresh) await write(`from ${runGit('rev-parse', ref)}
`);
  let bytes = 0;
  for (const [path, row] of source(fresh)) {
    const body = '---\n' + JSON.stringify(row) + '\n---\n';
    const size = Buffer.byteLength(body);
    bytes += size;
    await write(`M 100644 inline ${path}
data ${size}
${body}
`);
  }
  child.stdin.end('\ndone\n');
  const [status] = await closed;
  assert.equal(status, 0);
  return { revision: runGit('rev-parse', ref), bytes };
}
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
for (const [zip, directory] of [[packageWorkspace(join(archives, 'work')), workspace],
  [packageAccess(join(archives, 'access')), access]]) execFileSync(tar, ['-xf', zip, '-C', directory]);

function run(file, request) {
  const child = spawnSync(process.execPath, [file], { cwd: root, env, input: JSON.stringify(request),
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  return { body: JSON.parse(child.stdout), bytes: Buffer.byteLength(child.stdout) };
}
const builder = join(workspace, 'kit/cli/kb-index.mjs');
function build(output, extra = {}) {
  const t = performance.now();
  const result = run(builder, { root: repo, ref, target, audience, output: join(root, output + '.sqlite'), batchSize, ...extra }).body;
  return { ...result, ms: Math.round(performance.now() - t) };
}
const initial = await emitTree(false);
const first = build('initial', { checkpoint: join(root, 'cold-checkpoint.sqlite'), batchBudget });
const resumed = first.status === 'partial' ? build('initial', { checkpoint: first.checkpoint }) : first;
const delta = await emitTree(true);
const incremental = build('incremental', { previous: resumed.output });
const clean = build('clean');
assert.equal(incremental.snapshot, clean.snapshot);
assert.equal(incremental.projection.mode, 'incremental');
const launcher = join(access, 'kit/cli/kb-access.mjs');
const cursorKey = randomBytes(32).toString('hex');
function bind(data, old = resumed) {
  writeFileSync(join(access, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey, targets: [{
    id: target, audience, current: data.snapshot,
    snapshots: [old, data].map(item => ({ snapshot: item.snapshot, knownAt: item.knownAt, path: item.output })),
  }] }));
}
const probe = (data, op, fields) => {
  const started = performance.now();
  const result = run(launcher, { providerV: 2, requestId: 'scale', target, snapshot: data.snapshot, op, ...fields });
  return { ...result, ms: Math.round(performance.now() - started) };
};
const primary = { refs: [name(0) + '/check-0', name(pages - 1) + '/check-0'], projection: 'clause' };
bind(incremental);
const check = probe(incremental, 'fetch', primary);
const t = performance.now();
const neighbors = { roots: [rootId + '.key'], relation: 'depends_on', direction: 'in', pageSize: 64 };
let next;
let trips = 0;
let bytes = 0;
const expected = new Set(Array.from({ length: Math.min(clauses, 100_000) }, (_, i) =>
  name(Math.floor(i / perFile)) + '/check-' + i % perFile));
const found = new Set();
let received = 0;
let unrelatedReturned = 0;
let duplicateReturned = 0;
do {
  const response = probe(incremental, 'neighbors', { ...neighbors, ...(next ? { cursor: next } : {}) });
  for (const edge of response.body.items) {
    received++;
    if (edge.to !== rootId + '.key' || edge.relation !== 'depends_on' || !expected.has(edge.from)) {
      unrelatedReturned++;
      continue;
    }
    if (found.has(edge.from)) duplicateReturned++;
    else found.add(edge.from);
  }
  next = response.body.nextCursor;
  bytes += response.bytes;
  trips++;
} while (next);
const readMs = Math.round(performance.now() - t);
const missingExpected = expected.size - found.size;
assert.deepEqual({ unrelatedReturned, duplicateReturned, missingExpected },
  { unrelatedReturned: 0, duplicateReturned: 0, missingExpected: 0 });
const diff = probe(incremental, 'diff', { left: resumed.snapshot, right: incremental.snapshot,
  subject: name(0) + '/check-0', question: '结果变化', inputs: { segment: 0, event: '处理', stage: '执行' } });
assert.equal(diff.body.items[0].change, 'content');
bind(clean);
const coldReadback = probe(clean, 'fetch', primary);
assert.deepEqual(coldReadback.body, check.body);

function compare(logical, other) {
  const left = new DatabaseSync(logical.output, { readOnly: true });
  const right = new DatabaseSync(other.output, { readOnly: true });
  let compared = 0;
  function rebased(row, data) {
    return JSON.parse(JSON.stringify(row), (_, value) => {
      if (typeof value !== 'string') return value;
      const match = /^([a-f0-9]{40}|[a-f0-9]{64})(?:\/(.+))?$/.exec(value);
      const version = match && data.rebases?.[match[1]];
      return version ? version + (match[2] ? '/' + match[2] : '') : value;
    });
  }
  try {
    for (const [table, keys, columns] of [
      ['members', 'id', 'id, ref, page, revision, kind, type, name, payload, accesses, limited'],
      ['rules', 'id', 'id, controls, event, stage, data, accesses'],
      ['edges', 'id', '*'], ['priorities', 'rule, id', '*'], ['edge_gaps', 'root, relation, direction, owner', '*'],
    ]) {
      const query = `SELECT ${columns} FROM ${table} ORDER BY ${keys}`;
      const rows = right.prepare(query).iterate();
      function details(record) {
        return Object.fromEntries(Object.entries(record).map(([key, value]) => [key,
          ['payload', 'data', 'accesses'].includes(key) ? JSON.parse(value) : value]));
      }
      for (const row of left.prepare(query).iterate()) {
        const expected = rows.next();
        assert.ok(!expected.done, table);
        assert.deepEqual(rebased(details(row), logical), details(expected.value), table);
        compared++;
      }
      assert.ok(rows.next().done, table);
    }
  } finally {
    left.close();
    right.close();
  }
  return compared;
}
const compared = compare(incremental, clean);
console.log(JSON.stringify({ clauses, perFile, changedPages, initial, delta, first, resumed, incremental, clean,
  checkedRows: compared,
  readback: { incrementalFetchMs: check.ms, cleanFetchMs: coldReadback.ms, diffMs: diff.ms },
  related: { expectedEdges: expected.size, received, unrelatedReturned, duplicateReturned, missingExpected,
    trips, bytes, ms: readMs, unrelatedPagesRead: 'unmeasured' },
  memory: { metric: 'process.resourceUsage().maxRSS', unit: 'KiB', process: 'isolated build CLI; Git children excluded' } }));
