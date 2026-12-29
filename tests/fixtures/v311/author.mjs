import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../../../scripts/build.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb311-'));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
const kit = join(base, 'kit');
buildWorkspace(kit);
let count = 0;

const settings = { GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const importer = workspace => name => import(pathToFileURL(join(workspace, 'kit', name + '.mjs')).href);
export const importKit = importer(kit);

/** A formal K with the given records and files, and a workspace that has registered nothing else. */
export async function library(records, files = {}) {
  const root = join(base, String(++count));
  const [workspace, knowledge] = ['W', 'K'].map(name => join(root, name));
  cpSync(kit, workspace, { recursive: true });
  mkdirSync(knowledge, { recursive: true });
  const env = { ...process.env, ...settings };
  const git = (...args) => execFileSync('git', args, { cwd: knowledge, env, encoding: 'utf8' });
  const { renderRecord } = await importer(workspace)('knowledge/format');
  const put = (path, text) => { mkdirSync(dirname(join(knowledge, path)), { recursive: true }); writeFileSync(join(knowledge, path), text); };
  const save = (...rows) => { for (const row of rows) put('kb/' + row.id + '.md', renderRecord({ evidence: [], ...row })); };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=reviewer', '-c', 'user.email=reviewer@example.invalid', 'commit', '-qm', 'reviewed');
    return git('rev-parse', 'HEAD').trim();
  };
  git('init', '-q', '-b', 'main', '--template=');
  save(...records);
  for (const [path, text] of Object.entries(files)) put(path, text);
  commit();
  const call = (args, input) => {
    const result = spawnSync(process.execPath, [join(workspace, 'kit/cli/kb.mjs'), workspace, ...args, '--json'], { cwd: root, env, encoding: 'utf8',
      timeout: 120_000, maxBuffer: 1 << 28, input: typeof input === 'string' ? input : JSON.stringify(input) });
    assert.ifError(result.error);
    return { code: result.status, body: JSON.parse(result.stdout) };
  };
  const setup = call(['init', '--config-file', '-', '--apply'], { format: 1, sources: [], knowledge: { id: 'shared', root: knowledge, ref: 'refs/heads/main' } });
  assert.equal(setup.body.result, 'applied', JSON.stringify(setup.body));
  const organize = (action, rest = {}) => call(['organize', '--request-file', '-'], { format: 'kb.organize/1', action, target: 'shared',
    base: git('rev-parse', 'HEAD').trim(), ...rest });
  /** Previews, prepares and merges one organization change the way a reviewer would. */
  const adopt = layout => {
    const shown = organize('preview', { layout }).body;
    assert.deepEqual(shown.problems, [], JSON.stringify(shown));
    const ready = organize('prepare', { layout, previewDigest: shown.previewDigest }).body;
    if (ready.result === 'prepared') { git('apply', '--index', join(workspace, ready.patch)); commit(); }
    return { shown, ready };
  };
  return { root, workspace, knowledge, load: importer(workspace), git, put, save, commit, call, organize, adopt };
}

/** A fresh workspace over the given originals, driven through the installed command in separate processes. */
export function open(files, goal, { identity = true, shared, more = {}, kind = 'directory', domain } = {}) {
  const root = join(base, String(++count));
  const [workspace, material] = ['W', 'S'].map(name => join(root, name));
  const knowledge = shared ?? join(root, 'K');
  cpSync(kit, workspace, { recursive: true });
  mkdirSync(knowledge, { recursive: true });
  const put = (path, text) => {
    mkdirSync(dirname(join(material, path)), { recursive: true });
    writeFileSync(join(material, path), text);
  };
  for (const [path, text] of Object.entries(files)) put(path, text);
  // Further sources live beside the first one, each registered under its own name.
  const others = Object.entries(more).map(([id, rows]) => {
    for (const [path, text] of Object.entries(rows)) put(join('..', id, path), text);
    return { id, root: join(root, id), kind: 'directory' };
  });
  const env = { ...process.env, ...settings };
  delete env.KB_USE_CHECK_SUGGESTIONS;
  const git = (...args) => execFileSync('git', args, { cwd: knowledge, env, encoding: 'utf8' });
  if (!shared) git('init', '-q', '-b', 'main', '--template=');
  if (kind === 'git') for (const args of [['init', '-q', '-b', 'main', '--template='], ['add', '-A'],
    ['-c', 'user.name=author', '-c', 'user.email=author@example.invalid', 'commit', '-qm', 'material']]) execFileSync('git', args, { cwd: material, env });
  function call(args, input, extra = {}) {
    const result = spawnSync(process.execPath, [join(workspace, 'kit/cli/kb.mjs'), workspace, ...args, '--json'], { cwd: root,
      env: { ...env, ...extra }, encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 28, input: typeof input === 'string' ? input : JSON.stringify(input) });
    assert.ifError(result.error);
    return { code: result.status, raw: result.stdout, note: result.stderr, body: JSON.parse(result.stdout) };
  }
  const run = (args, input) => {
    const answer = call(args, input);
    assert.equal(answer.code, 0, args.join(' ') + '\n' + answer.raw + answer.note);
    return answer.body;
  };
  assert.equal(run(['init', '--config-file', '-', '--apply'], { format: 1, sources: [{ id: 'notes', root: material, kind }, ...others],
    knowledge: { id: 'shared', root: knowledge, ref: 'refs/heads/main' },
    ...identity ? { authoring: { identity: { strategy: 'anchored-local/1', namespace: 'sample', period: 'test' } } } : {}, domain }).result, 'applied');
  const { task, next: { item } } = run(['build', '--source', 'notes', ...others.flatMap(({ id }) => ['--source', id]), '--goal-file', '-'], goal);
  const at = () => run(['review', opened.task, '--summary']).writeRevision;
  const write = (head, body, extra) => call(['write', opened.task, '--request-file', '-'],
    ['format: kb.prose/1', ...Object.entries({ at: at(), ...head }).filter(([, value]) => value !== undefined)
      .map(([key, value]) => key + ': ' + value), '', body].join('\n'), extra);
  /** Merges the prepared change the way a reviewer would, outside the author's workspace. */
  const adopt = () => {
    const { patch } = run(['prepare', opened.task]);
    git('apply', '--index', join(workspace, patch));
    git('-c', 'user.name=reviewer', '-c', 'user.email=reviewer@example.invalid', 'commit', '-qm', 'adopt');
  };
  // A test may move on to a successor by setting task.
  const opened = { load: importer(workspace), root, workspace, material, knowledge, task, item, git, adopt, run, call, put, at, write };
  return opened;
}
