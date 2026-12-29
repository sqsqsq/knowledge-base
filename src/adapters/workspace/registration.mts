import {
  closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Problem } from '../../shared/values.mjs';

export { directory } from '../../access/directory.mjs';

export function load(root: string) {
  const file = join(root, 'kb.workspace.json');
  const config = lstatSync(file, { throwIfNoEntry: false });
  const local = lstatSync(join(root, '.kb'), { throwIfNoEntry: false });
  if (!config && !local) return undefined;
  if (!config?.isFile() || !local?.isDirectory()) {
    throw new Error('Unexpected workspace files');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
}

export function save(root: string, previous: string | undefined, content: string) {
  const file = join(root, 'kb.workspace.json');
  const local = join(root, '.kb');
  const pending = join(local, 'registration.tmp');
  if (previous === undefined) mkdirSync(local, { mode: 0o700 });
  try {
    const fd = openSync(pending, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, content);
      } finally {
        closeSync(fd);
      }
      if (previous === undefined) {
        linkSync(pending, file);
      } else {
        if (load(root) !== previous) throw new Error('Configuration changed');
        if (retired(root)) throw new Problem('stale_input', '此工作区已迁移，写端已停用');
        renameSync(pending, file);
      }
    } finally {
      if (lstatSync(pending, { throwIfNoEntry: false })) unlinkSync(pending);
    }
  } catch (error) {
    if (previous === undefined) rmdirSync(local);
    throw error;
  }
}

export const migrationMarker = (root: string) => join(root, '.kb', 'migrated.json');
export const retired = (root: string) => !!lstatSync(migrationMarker(root), { throwIfNoEntry: false });
