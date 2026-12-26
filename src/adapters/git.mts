import { spawnSync } from 'node:child_process';
import { gitEnvironment } from '../access/git.mjs';
export { inspectGit, head, hasCommit, missingBlobs, readBlob, tree, blobs } from '../access/git.mjs';

function run(root: string, args: string[], diff = false) {
  const { git, env } = gitEnvironment();
  const result = spawnSync(git, ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0 && !(diff && result.status === 1)) throw new Error('Git inspection failed');
  return result.stdout.toString('utf8');
}

export function dirty(root: string) {
  return !!run(root, ['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=all']).trim();
}

export function patch(root: string) {
  const data = run(root, [
    '-c', 'core.autocrlf=false', 'diff', '--no-index', '--no-color', '--no-renames', '--no-ext-diff',
    '--no-textconv', '--binary', '--', 'before', 'after',
  ], true);
  return data.split('\n').map(line => {
    if (/^(diff --git |--- |\+\+\+ )/.test(line)) return line.replace(/([ab])\/(before|after)\//g, '$1/');
    return line;
  }).join('\n');
}
