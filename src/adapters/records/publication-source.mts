import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitEnvironment } from './read/git.mjs';
import { diffMode, isFormalMarkdown, treeRow } from './formal-git-rows.mjs';

// The synchronous workspace API can consume bounded chunks without buffering Git stdout in spawnSync.
function* rows(root: string, args: string[]) {
  const { git, env } = gitEnvironment();
  const dir = mkdtempSync(join(tmpdir(),'kb-formal-'));
  const path = join(dir,'git.out');
  try {
    const output = openSync(path,'wx');
    try {
      const result = spawnSync(git,['--no-replace-objects','--literal-pathspecs','-c','core.fsmonitor=false',...args],
        { cwd: root, env, windowsHide: true, stdio: ['ignore',output,'ignore'] });
      if (result.status !== 0) throw new Error('Could not read the fixed formal tree');
    } finally { closeSync(output); }
    const input = openSync(path,'r');
    try {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      const decoder = new TextDecoder('utf8',{ fatal: true });
      let remainder = '';
      for (let size = readSync(input,buffer); size; size = readSync(input,buffer)) {
        const parts = (remainder + decoder.decode(buffer.subarray(0,size),{ stream: true })).split('\0');
        remainder = parts.pop()!;
        yield* parts;
      }
      if (remainder || decoder.decode()) throw new Error('Incomplete formal tree response');
    } finally { closeSync(input); }
  } finally {
    try { unlinkSync(path); } finally { rmdirSync(dir); }
  }
}

export function* publicationTree(root: string, revision: string, paths: string[] = []) {
  for (const row of rows(root,['ls-tree','-rzl','--full-tree',revision,'--',...paths])) {
    const entry = treeRow(row);
    if (!isFormalMarkdown(entry.path)) continue;
    if (entry.path.startsWith('kb/') && (!entry.regular || entry.size > 2 * 1024 * 1024)) {
      throw new Error('Unsupported formal record type or size');
    }
    if (entry.regular && entry.size <= 2 * 1024 * 1024) yield entry;
  }
}

export function* publicationDelta(root: string, before: string, after: string) {
  if (before === after) return;
  let change: ReturnType<typeof diffMode> | undefined;
  for (const row of rows(root,['diff-tree','--no-commit-id','--raw','-r','-z','--no-renames','--no-abbrev',before,after])) {
    if (!change) change = diffMode(row);
    else {
      if (isFormalMarkdown(row)) yield { path: row, ...change };
      change = undefined;
    }
  }
  if (change) throw new Error('Incomplete formal tree difference');
}
