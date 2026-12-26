import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { directory } from './read/directory.mjs';
import { blobs, gitEnvironment, inspectGit, type tree } from './read/git.mjs';
import { treeEntries } from '../sources/tree-stream.mjs';
import { diffMode, isFormalMarkdown } from './formal-git-rows.mjs';

type Entry = ReturnType<typeof tree>[number];

export function formalSource(root: string, ref: string) {
  const base = directory(root);
  const info = inspectGit(base, ['.git'], ref);
  if (info.status !== 'resolved' || !info.commit) throw new Error('Could not resolve the requested formal Git ref');
  return { root: base, revision: info.commit, lineage: ref };
}

async function* gitRows(root: string, args: string[]) {
  const { git, env } = gitEnvironment();
  const process = spawn(git, ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args],
    { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const completion = once(process, 'close').then(([code]) => code === 0, () => false);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let remainder = '';
  try {
    for await (const chunk of process.stdout) {
      const rows = (remainder + decoder.decode(chunk, { stream: true })).split('\0');
      remainder = rows.pop()!;
      yield* rows;
    }
    if (remainder || decoder.decode() || !await completion) throw new Error('Could not read the fixed formal tree');
  } finally {
    if (process.exitCode === null) process.kill();
    await completion;
  }
}

const formalPath = (path: string) => path.startsWith('kb/') && isFormalMarkdown(path);

export async function* recordBatches(root: string, revision: string, batchSize = 2048) {
  let batch: Entry[] = [];
  let bytes = 0;
  for await (const file of treeEntries(root, revision, ['kb/'])) {
    if (!formalPath(file.path)) continue;
    if (!file.regular || file.size > 2 * 1024 * 1024) throw new Error('Unsupported formal record type or size');
    const { size } = file;
    if (batch.length >= batchSize || bytes + size > 4 * 1024 * 1024) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += size;
  }
  if (batch.length) yield batch;
}

export async function* changedFiles(root: string, before: string, after: string) {
  let change: ReturnType<typeof diffMode> | undefined;
  for await (const row of gitRows(root, [
    'diff-tree', '--no-commit-id', '--raw', '-r', '-z', '--no-renames', '--no-abbrev', before, after, '--', 'kb/',
  ])) {
    if (!change) {
      change = diffMode(row);
      continue;
    }
    if (formalPath(row)) yield { path: row, ...change };
    change = undefined;
  }
  if (change) throw new Error('Incomplete formal tree difference');
}

export function readRecords(root: string, files: Entry[]) {
  return blobs(root, files);
}
