import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { gitEnvironment } from '../../access/git.mjs';
import { treeRow } from '../records/formal-git-rows.mjs';

// This is the read-only tree iterator used by production discovery. The pathspec
// is explicit so the formal-record adapter can use the same stream for kb/.
export async function* treeEntries(root: string, revision: string, paths: string[] = []) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error('Invalid fixed Git object');
  const { git, env } = gitEnvironment();
  const child = spawn(git, [
    '--no-replace-objects', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
    'ls-tree', '-rzl', '--full-tree', revision, '--', ...paths,
  ], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const completion = once(child, 'close').then(([code]) => code === 0, () => false);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let remainder = '';
  try {
    for await (const chunk of child.stdout) {
      const rows = (remainder + decoder.decode(chunk, { stream: true })).split('\0');
      remainder = rows.pop()!;
      for (const row of rows) yield treeRow(row);
    }
    if (remainder || decoder.decode() || !await completion) throw new Error('Could not finish the fixed Git tree');
  } finally {
    if (child.exitCode === null) child.kill();
    await completion;
  }
}
