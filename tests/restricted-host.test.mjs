import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

test('a host that denies pipes still reads Git and Python originals', async t => {
  const root = mkdtempSync(join(tmpdir(), 'kb-restricted-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const output = join(root, 'package');
  mkdirSync(output);
  buildWorkspace(output);
  const kit = path => import(pathToFileURL(join(output, 'kit', path)).href);
  writeFileSync(join(root, '.gitignore'), 'package/\n');
  git('init', '-q', '-b', 'main', '--template=');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs/规则.md'), '# 规则\n');
  writeFileSync(join(root, 'a.py'), 'def f(x):\n    return x\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'x');

  const { spawnSync, spawn } = childProcess;
  const denied = Object.assign(new Error('denied'), { code: 'EPERM' });
  let refused = 0;
  const piped = options => [options?.stdio ?? 'pipe'].flat().includes('pipe');
  childProcess.spawnSync = (file, args, options) => piped(options) ? (refused++, { status: null, error: denied, stdout: null }) :
    spawnSync(file, args, options);
  childProcess.spawn = (file, args, options) => { if (piped(options)) throw denied; return spawn(file, args, options); };
  syncBuiltinESMExports();
  t.after(() => { Object.assign(childProcess, { spawnSync, spawn }); syncBuiltinESMExports(); });

  const { inspectGit, tree, blobs, hasCommit, missingBlobs } = await kit('adapters/records/read/git.mjs');
  const { treeEntries } = await kit('adapters/sources/tree-stream.mjs');
  const { python } = await kit('adapters/syntax/analyze.mjs');
  const found = inspectGit(root, ['.git'], 'refs/heads/main');
  assert.equal(found.status, 'resolved');
  assert.equal(hasCommit(root, '0'.repeat(40)), false);
  const files = tree(root, found.commit);
  assert.deepEqual(files.map(file => file.path), ['.gitignore', 'a.py', 'docs/规则.md']);
  assert.equal(blobs(root, files).get('docs/规则.md').toString('utf8'), '# 规则\n');
  assert.deepEqual(missingBlobs(root, [files[0].object, '1'.repeat(40)]), ['1'.repeat(40)]);
  const streamed = [];
  for await (const entry of treeEntries(root, found.commit)) streamed.push(entry.path);
  assert.deepEqual(streamed, ['.gitignore', 'a.py', 'docs/规则.md']);
  assert.equal(python(['def f(x):\n    return x\n']).length, 1);
  assert.equal(refused, 1);
});
